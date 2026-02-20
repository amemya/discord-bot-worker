/**
 * Shared type definitions for the Discord Gateway template.
 */

// ── Discord Gateway payload ─────────────────────────────────────
export interface GatewayPayload {
    op: number;
    d: unknown;
    s?: number | null;
    t?: string | null;
}

// ── Worker environment bindings ─────────────────────────────────
export interface Env {
    DISCORD_GATEWAY: DurableObjectNamespace;
    DISCORD_TOKEN: string;
}

// ── EventHandler interface ──────────────────────────────────────
/**
 * Bot 固有のロジックを実装するためのインターフェース。
 * Gateway 基盤はこのインターフェースを通じてイベントを委譲する。
 */
export interface EventHandler {
    /** Bot が必要とする Gateway Intents ビットフラグ */
    intents: number;

    /**
     * DISPATCH イベント (op:0) の処理。
     * Gateway が受信したすべての DISPATCH イベントがここに渡される。
     */
    onDispatch(event: string, data: unknown, env: Env): Promise<void> | void;

    /** READY イベント発生時に呼ばれる（省略可） */
    onReady?(data: unknown): void;

    /** RESUMED イベント発生時に呼ばれる（省略可） */
    onResumed?(): void;
}

// ── Common Discord Intents ──────────────────────────────────────
/** よく使う Intents の定数 */
export const Intents = {
    GUILDS: 1 << 0,
    GUILD_MEMBERS: 1 << 1,
    GUILD_MODERATION: 1 << 2,
    GUILD_EXPRESSIONS: 1 << 3,
    GUILD_INTEGRATIONS: 1 << 4,
    GUILD_WEBHOOKS: 1 << 5,
    GUILD_INVITES: 1 << 6,
    GUILD_VOICE_STATES: 1 << 7,
    GUILD_PRESENCES: 1 << 8,
    GUILD_MESSAGES: 1 << 9,
    GUILD_MESSAGE_REACTIONS: 1 << 10,
    GUILD_MESSAGE_TYPING: 1 << 11,
    DIRECT_MESSAGES: 1 << 12,
    DIRECT_MESSAGE_REACTIONS: 1 << 13,
    DIRECT_MESSAGE_TYPING: 1 << 14,
    MESSAGE_CONTENT: 1 << 15,
    GUILD_SCHEDULED_EVENTS: 1 << 16,
    AUTO_MODERATION_CONFIGURATION: 1 << 20,
    AUTO_MODERATION_EXECUTION: 1 << 21,
} as const;
