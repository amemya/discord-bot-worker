import { DiscordGateway, registerHandler } from "./gateway";
import { botHandler } from "./bot/handlers";
import type { Env } from "./types";

// Bot ハンドラを Gateway に登録（モジュール初期化時に実行）
registerHandler(botHandler);

export { DiscordGateway };

/** Singleton DO stub */
function getGatewayStub(env: Env) {
    const id = env.DISCORD_GATEWAY.idFromName("discord-gateway");
    return env.DISCORD_GATEWAY.get(id);
}

export default {
    /**
     * HTTP handler – simple routing for manual control
     */
    async fetch(request: Request, env: Env): Promise<Response> {
        const url = new URL(request.url);

        switch (url.pathname) {
            case "/start": {
                const stub = getGatewayStub(env);
                return stub.fetch(
                    new Request("https://do/start", {
                        headers: { "X-Discord-Token": env.DISCORD_TOKEN },
                    })
                );
            }

            case "/stop": {
                const stub = getGatewayStub(env);
                return stub.fetch(new Request("https://do/stop"));
            }

            case "/status": {
                const stub = getGatewayStub(env);
                return stub.fetch(new Request("https://do/status"));
            }

            default:
                return new Response("Not Found", { status: 404 });
        }
    },

    /**
     * Cron handler – keeps the DO alive by pinging it every minute
     */
    async scheduled(
        _event: ScheduledEvent,
        env: Env,
        _ctx: ExecutionContext
    ): Promise<void> {
        const stub = getGatewayStub(env);
        await stub.fetch(
            new Request("https://do/keepalive", {
                headers: { "X-Discord-Token": env.DISCORD_TOKEN },
            })
        );
    },
};
