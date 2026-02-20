/**
 * Bot 固有のイベントハンドラ。
 *
 * ここを書き換えて、Bot のロジックを実装してください。
 * Gateway 基盤（gateway.ts）を変更する必要はありません。
 *
 * ※ discord.js は使えません。メッセージ送信などは Discord REST API を直接呼びます。
 */

import type { Env, EventHandler } from "../types";
import { Intents } from "../types";

// ── Discord REST API ヘルパー ────────────────────────────────────
const DISCORD_API = "https://discord.com/api/v10";

/** 指定チャンネルにメッセージを送信する */
async function sendMessage(
    channelId: string,
    content: string,
    token: string
): Promise<void> {
    const res = await fetch(`${DISCORD_API}/channels/${channelId}/messages`, {
        method: "POST",
        headers: {
            Authorization: `Bot ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ content }),
    });
    if (!res.ok) {
        console.log(`[Bot] sendMessage failed: ${res.status} ${await res.text()}`);
    }
}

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

    async onDispatch(event: string, data: unknown, env: Env) {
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

                // ── コマンド処理 ──
                if (msg.content === "!ping") {
                    await sendMessage(msg.channel_id, "pong!", env.DISCORD_TOKEN);
                }

                break;
            }

            // ── 他のイベントハンドラをここに追加 ──
            // case "INTERACTION_CREATE": { ... }
        }
    },
};
