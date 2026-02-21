/**
 * DiscordGateway — Durable Object that maintains a persistent WebSocket
 * connection to the Discord Gateway (v10).
 *
 * Responsibilities:
 *  - IDENTIFY / RESUME based on stored session state
 *  - HEARTBEAT at the interval specified by Discord
 *  - Persist session_id, seq, resume_gateway_url for RESUME
 *  - Alarm-based self-recovery if evicted
 *
 * Bot 固有のロジックは EventHandler インターフェースを通じて委譲される。
 * このファイル自体はテンプレートとして変更不要。
 */

import type { Env, EventHandler, GatewayPayload } from "./types";

// ── Discord Gateway opcodes ──────────────────────────────────────
const GatewayOp = {
    DISPATCH: 0,
    HEARTBEAT: 1,
    IDENTIFY: 2,
    PRESENCE_UPDATE: 3,
    RESUME: 6,
    RECONNECT: 7,
    INVALID_SESSION: 9,
    HELLO: 10,
    HEARTBEAT_ACK: 11,
} as const;

// Close codes where we must NOT resume (need fresh IDENTIFY)
const NON_RESUMABLE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

// ── Module-level handler registry ───────────────────────────────
// DO はランタイムが生成するため、モジュールスコープでハンドラを登録する
let _registeredHandler: EventHandler | null = null;

/** Bot のイベントハンドラを登録する。index.ts から呼び出す。 */
export function registerHandler(handler: EventHandler): void {
    _registeredHandler = handler;
}

// ── Durable Object ──────────────────────────────────────────────
export class DiscordGateway implements DurableObject {
    private state: DurableObjectState;
    private env: Env;
    private ws: WebSocket | null = null;
    private connecting = false;
    private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
    private heartbeatAcked = true;
    private token: string | null = null;
    private handler: EventHandler | null = _registeredHandler;

    // Persisted across evictions
    private sessionId: string | null = null;
    private seq: number | null = null;
    private resumeGatewayUrl: string | null = null;

    constructor(state: DurableObjectState, env: Env) {
        this.state = state;
        this.env = env;

        // Restore persisted state on construction
        this.state.blockConcurrencyWhile(async () => {
            this.sessionId =
                (await this.state.storage.get<string>("session_id")) ?? null;
            this.seq = (await this.state.storage.get<number>("seq")) ?? null;
            this.resumeGatewayUrl =
                (await this.state.storage.get<string>("resume_gateway_url")) ?? null;
            this.token =
                (await this.state.storage.get<string>("token")) ?? null;
        });
    }

    // ── HTTP router ──────────────────────────────────────────────
    async fetch(request: Request): Promise<Response> {
        const url = new URL(request.url);

        // Accept token from the Worker layer
        const headerToken = request.headers.get("X-Discord-Token");
        if (headerToken) {
            this.token = headerToken;
            await this.state.storage.put("token", headerToken);
        }

        switch (url.pathname) {
            case "/start":
                return this.handleStart();

            case "/stop":
                return this.handleStop();

            case "/status":
                return this.handleStatus();

            case "/keepalive":
                return this.handleKeepalive();

            default:
                return new Response("Unknown path", { status: 404 });
        }
    }

    // ── Alarm (self-wake) ────────────────────────────────────────
    async alarm(): Promise<void> {
        this.log("alarm fired — checking connection health");
        if (!this.ws || this.ws.readyState !== WebSocket.READY_STATE_OPEN) {
            this.log("ws not open, attempting reconnect");
            await this.connect();
        }
        // Re-schedule next alarm
        await this.scheduleAlarm();
    }

    // ── Route handlers ──────────────────────────────────────────
    private async handleStart(): Promise<Response> {
        if (this.ws && this.ws.readyState === WebSocket.READY_STATE_OPEN) {
            return Response.json({ status: "already_connected" });
        }
        if (!this.token) {
            return Response.json({ error: "no token provided" }, { status: 400 });
        }
        await this.connect();
        return Response.json({ status: "connecting" });
    }

    private handleStop(): Response {
        this.cleanup();
        // Also clear session so next start is a fresh IDENTIFY
        this.sessionId = null;
        this.seq = null;
        this.resumeGatewayUrl = null;
        this.state.storage.delete("session_id");
        this.state.storage.delete("seq");
        this.state.storage.delete("resume_gateway_url");
        return Response.json({ status: "stopped" });
    }

    private handleStatus(): Response {
        return Response.json({
            connected:
                this.ws !== null &&
                this.ws.readyState === WebSocket.READY_STATE_OPEN,
            session_id: this.sessionId,
            seq: this.seq,
            resume_gateway_url: this.resumeGatewayUrl,
        });
    }

    private async handleKeepalive(): Promise<Response> {
        if (!this.ws || this.ws.readyState !== WebSocket.READY_STATE_OPEN) {
            if (this.token) {
                this.log("keepalive: ws dead, reconnecting");
                await this.connect();
                return Response.json({ action: "reconnecting" });
            }
            return Response.json({ action: "no_token" });
        }
        return Response.json({ action: "alive" });
    }

    // ── Connection logic ─────────────────────────────────────────
    private async connect(): Promise<void> {
        // 排他制御: 同時に複数の接続を張らない
        if (this.connecting) {
            this.log("connect() already in progress, skipping");
            return;
        }
        this.connecting = true;

        try {
            // 古い WebSocket が残っていたらクローズ
            if (this.ws) {
                this.log("closing stale WebSocket before reconnect");
                try {
                    this.ws.close(1000, "reconnecting");
                } catch {
                    // ignore
                }
                this.ws = null;
                this.stopHeartbeat();
            }

            // Determine the Gateway URL
            let gatewayUrl = this.resumeGatewayUrl;
            if (!gatewayUrl) {
                gatewayUrl = await this.fetchGatewayUrl();
            }
            if (!gatewayUrl) {
                this.log("failed to get gateway URL");
                return;
            }

            // CF Workers fetch() requires https:// scheme for WebSocket upgrade
            const httpsUrl = gatewayUrl.replace("wss://", "https://");
            const wsUrl = `${httpsUrl}/?v=10&encoding=json`;
            this.log(`connecting to ${wsUrl}`);

            const resp = await fetch(wsUrl, {
                headers: { Upgrade: "websocket" },
            });
            const ws = resp.webSocket;
            if (!ws) {
                this.log("failed to obtain webSocket from response");
                return;
            }

            ws.accept();
            this.ws = ws;

            ws.addEventListener("message", (event) => {
                this.handleMessage(event);
            });

            ws.addEventListener("close", (event) => {
                this.handleClose(event.code, event.reason);
            });

            ws.addEventListener("error", (event) => {
                this.log(`ws error: ${String(event)}`);
            });

            // Schedule alarm for self-recovery
            await this.scheduleAlarm();
        } catch (err) {
            this.log(`connect error: ${String(err)}`);
        } finally {
            this.connecting = false;
        }
    }

    // ── Message handling ─────────────────────────────────────────
    private handleMessage(event: MessageEvent): void {
        let payload: GatewayPayload;
        try {
            payload = JSON.parse(String(event.data)) as GatewayPayload;
        } catch {
            this.log("failed to parse message");
            return;
        }

        // Update sequence number
        if (payload.s !== null && payload.s !== undefined) {
            this.seq = payload.s;
            this.state.storage.put("seq", this.seq);
        }

        switch (payload.op) {
            case GatewayOp.HELLO:
                this.onHello(payload);
                break;

            case GatewayOp.HEARTBEAT_ACK:
                this.heartbeatAcked = true;
                break;

            case GatewayOp.HEARTBEAT:
                // Discord asked us to heartbeat immediately
                this.sendHeartbeat();
                break;

            case GatewayOp.DISPATCH:
                this.onDispatch(payload);
                break;

            case GatewayOp.RECONNECT:
                this.log("received RECONNECT, closing to resume");
                this.ws?.close(4000, "reconnect requested");
                break;

            case GatewayOp.INVALID_SESSION:
                this.onInvalidSession(payload);
                break;
        }
    }

    // ── op:10 HELLO ──────────────────────────────────────────────
    private onHello(payload: GatewayPayload): void {
        const d = payload.d as { heartbeat_interval: number };
        const interval = d.heartbeat_interval;
        this.log(`HELLO received — heartbeat_interval=${interval}ms`);

        this.startHeartbeat(interval);

        // Decide: RESUME or IDENTIFY
        if (this.sessionId && this.seq !== null) {
            this.sendResume();
        } else {
            this.sendIdentify();
        }
    }

    // ── op:0 DISPATCH ────────────────────────────────────────────
    private onDispatch(payload: GatewayPayload): void {
        const event = payload.t ?? "";

        // Gateway 基盤としての処理
        switch (event) {
            case "READY": {
                const d = payload.d as {
                    session_id: string;
                    resume_gateway_url: string;
                };
                this.sessionId = d.session_id;
                this.resumeGatewayUrl = d.resume_gateway_url;
                this.state.storage.put("session_id", this.sessionId);
                this.state.storage.put("resume_gateway_url", this.resumeGatewayUrl);
                this.log(`READY — session_id=${this.sessionId}`);
                this.handler?.onReady?.(payload.d);
                break;
            }

            case "RESUMED":
                this.log("RESUMED successfully");
                this.handler?.onResumed?.();
                break;
        }

        // すべての DISPATCH イベントをハンドラに委譲
        if (this.handler && event) {
            try {
                const result = this.handler.onDispatch(event, payload.d, this.env);
                if (result instanceof Promise) {
                    result.catch((err) =>
                        this.log(`handler error for ${event}: ${String(err)}`)
                    );
                }
            } catch (err) {
                this.log(`handler error for ${event}: ${String(err)}`);
            }
        }
    }

    // ── op:9 INVALID_SESSION ─────────────────────────────────────
    private onInvalidSession(payload: GatewayPayload): void {
        const resumable = payload.d as boolean;
        this.log(`INVALID_SESSION resumable=${resumable}`);

        if (!resumable) {
            // Clear session, reconnect with IDENTIFY after a brief delay
            this.sessionId = null;
            this.seq = null;
            this.resumeGatewayUrl = null;
            this.state.storage.delete("session_id");
            this.state.storage.delete("seq");
            this.state.storage.delete("resume_gateway_url");
        }

        // Close current connection; handleClose will reconnect
        this.ws?.close(4000, "invalid session");
    }

    // ── Close handling ───────────────────────────────────────────
    private handleClose(code: number, reason: string): void {
        this.log(`ws closed: code=${code} reason=${reason}`);
        this.stopHeartbeat();
        this.ws = null;

        // Non-resumable close codes → clear session
        if (NON_RESUMABLE_CODES.has(code)) {
            this.log(`non-resumable close code ${code}, clearing session`);
            this.sessionId = null;
            this.seq = null;
            this.resumeGatewayUrl = null;
            this.state.storage.delete("session_id");
            this.state.storage.delete("seq");
            this.state.storage.delete("resume_gateway_url");
        }

        // Fatal codes where we should NOT reconnect
        if (code === 4004) {
            this.log("4004 Authentication failed — not reconnecting");
            return;
        }
        if (code === 4014) {
            this.log("4014 Disallowed intent — not reconnecting");
            return;
        }

        // Alarm で再接続をスケジュール（setTimeout は DO スリープで消えるため使わない）
        this.log("scheduling reconnect via alarm");
        this.scheduleAlarm().catch((err) =>
            this.log(`failed to schedule alarm: ${String(err)}`)
        );
    }

    // ── IDENTIFY / RESUME / HEARTBEAT ────────────────────────────
    private sendIdentify(): void {
        if (!this.token) return;
        const intents = this.handler?.intents ?? 0;
        this.log(`sending IDENTIFY (intents=${intents})`);
        this.send({
            op: GatewayOp.IDENTIFY,
            d: {
                token: this.token,
                intents,
                properties: {
                    os: "cloudflare",
                    browser: "cloudflare-worker",
                    device: "cloudflare-worker",
                },
            },
        });
    }

    private sendResume(): void {
        if (!this.token) return;
        this.log(`sending RESUME session_id=${this.sessionId} seq=${this.seq}`);
        this.send({
            op: GatewayOp.RESUME,
            d: {
                token: this.token,
                session_id: this.sessionId,
                seq: this.seq,
            },
        });
    }

    private sendHeartbeat(): void {
        this.send({ op: GatewayOp.HEARTBEAT, d: this.seq });
    }

    private startHeartbeat(intervalMs: number): void {
        this.stopHeartbeat();
        this.heartbeatAcked = true;

        // Send first heartbeat with jitter as per Discord docs
        const jitter = Math.random();
        setTimeout(() => this.sendHeartbeat(), intervalMs * jitter);

        this.heartbeatInterval = setInterval(() => {
            if (!this.heartbeatAcked) {
                this.log("heartbeat not ACKed — zombie connection, closing");
                this.ws?.close(4000, "zombie connection");
                return;
            }
            this.heartbeatAcked = false;
            this.sendHeartbeat();
        }, intervalMs);
    }

    private stopHeartbeat(): void {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
    }

    // ── Helpers ──────────────────────────────────────────────────
    private send(data: Record<string, unknown>): void {
        if (this.ws && this.ws.readyState === WebSocket.READY_STATE_OPEN) {
            this.ws.send(JSON.stringify(data));
        }
    }

    private cleanup(): void {
        this.stopHeartbeat();
        if (this.ws) {
            try {
                this.ws.close(1000, "manual stop");
            } catch {
                // ignore
            }
            this.ws = null;
        }
    }

    private async fetchGatewayUrl(): Promise<string | null> {
        try {
            const resp = await fetch("https://discord.com/api/v10/gateway/bot", {
                headers: { Authorization: `Bot ${this.token}` },
            });
            if (!resp.ok) {
                this.log(`gateway/bot responded ${resp.status}`);
                return null;
            }
            const data = (await resp.json()) as { url: string };
            return data.url;
        } catch (err) {
            this.log(`fetchGatewayUrl error: ${String(err)}`);
            return null;
        }
    }

    private async scheduleAlarm(): Promise<void> {
        // Schedule alarm 30 seconds from now
        const alarmTime = Date.now() + 30_000;
        await this.state.storage.setAlarm(alarmTime);
    }

    private log(msg: string): void {
        console.log(`[DiscordGateway] ${msg}`);
    }
}
