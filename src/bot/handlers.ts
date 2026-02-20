/**
 * Bot 固有のイベントハンドラ。
 *
 * ここを書き換えて、Bot のロジックを実装してください。
 * Gateway 基盤（gateway.ts）を変更する必要はありません。
 */

import type { Env, EventHandler } from "../types";
import { Intents } from "../types";

export const botHandler: EventHandler = {
    // Bot が必要とする Intents を指定
    intents: Intents.GUILDS | Intents.GUILD_MESSAGES | Intents.MESSAGE_CONTENT,

    onReady(data) {
        const d = data as { user?: { username: string } };
        console.log(`[Bot] Ready as ${d.user?.username ?? "unknown"}`);
    },

    onResumed() {
        console.log("[Bot] Session resumed");
    },

    async onDispatch(event: string, data: unknown, _env: Env) {
        switch (event) {
            case "MESSAGE_CREATE": {
                const msg = data as {
                    content: string;
                    author: { id: string; bot?: boolean };
                    channel_id: string;
                };
                // Bot 自身のメッセージは無視
                if (msg.author.bot) return;

                console.log(
                    `[Bot] #${msg.channel_id} ${msg.author.id}: ${msg.content}`
                );

                // ── ここにメッセージ処理を追加 ──
                // 例: msg.content === "!ping" の場合にレスポンスを送る等
                break;
            }

            // ── 他のイベントハンドラをここに追加 ──
            // case "INTERACTION_CREATE": { ... }
        }
    },
};
