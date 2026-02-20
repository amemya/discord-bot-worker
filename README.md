# discord-bot-worker

Cloudflare Workers + Durable Objects で Discord Bot の Gateway 接続を永続的に維持するテンプレート。

## アーキテクチャ

```
┌─────────────┐    ┌──────────────────┐    ┌─────────────────┐
│ Cron (毎分)  │───▶│  Worker          │───▶│ Durable Object  │◀──WebSocket──▶ Discord Gateway v10
│ HTTP Request │───▶│  (index.ts)      │───▶│ (gateway.ts)    │
└─────────────┘    └──────────────────┘    └─────────────────┘
                          │                        ▲
                   registerHandler()          EventHandler
                          │                        │
                   ┌──────▼────────────────────────┘
                   │  bot/handlers.ts (Bot ロジック)
                   └───────────────────────────────
```

- **Worker** — HTTP / Cron エントリポイント。DO へリクエストを転送
- **Durable Object** — Discord Gateway への WebSocket 接続を保持・管理
- **EventHandler** — Bot 固有のロジックをプラグイン的に注入するインターフェース

## セットアップ

```bash
# 依存パッケージのインストール
npm install

# Discord Bot トークンをシークレットとして登録
wrangler secret put DISCORD_TOKEN

# デプロイ
wrangler deploy
```

## 使い方

### Bot の起動 / 停止 / 状態確認

```bash
# Gateway 接続を開始
curl https://<your-worker>.workers.dev/start

# 接続状態を確認
curl https://<your-worker>.workers.dev/status

# 接続を停止
curl https://<your-worker>.workers.dev/stop
```

Cron Trigger（毎分）が自動で keepalive を送り、接続が切れた場合は自動再接続します。

### Bot ロジックの実装

`src/bot/handlers.ts` を編集するだけで Bot の振る舞いを定義できます。  
Gateway 基盤（`src/gateway.ts`）を変更する必要はありません。

```typescript
// src/bot/handlers.ts
import type { Env, EventHandler } from "../types";
import { Intents } from "../types";

export const botHandler: EventHandler = {
    intents: Intents.GUILDS | Intents.GUILD_MESSAGES | Intents.MESSAGE_CONTENT,

    onReady(data) {
        console.log("[Bot] Ready!", data);
    },

    async onDispatch(event, data, env) {
        switch (event) {
            case "MESSAGE_CREATE":
                // メッセージ処理を書く
                break;
            case "INTERACTION_CREATE":
                // スラッシュコマンド処理を書く
                break;
        }
    },
};
```

## プロジェクト構成

```
src/
├── index.ts          # Worker エントリポイント + ハンドラ登録
├── gateway.ts        # DiscordGateway Durable Object (テンプレート)
├── types.ts          # 共通型定義 (EventHandler, Intents, etc.)
└── bot/
    └── handlers.ts   # Bot 固有ロジック (ここを編集)
```

## Gateway の機能

- **IDENTIFY / RESUME** — セッション状態に応じた自動切り替え
- **Heartbeat** — Discord 指定間隔での自動送信 + Zombie 検知
- **自動再接続** — ジッター付き遅延で再接続（致命的エラーを除く）
- **Alarm** — 30 秒ごとの自己ヘルスチェック
- **永続化** — `session_id`, `seq`, `resume_gateway_url` を Durable Object Storage に保存

## 必要な環境

- Cloudflare Workers（無料プランで動作）
- Node.js 18+
- Wrangler CLI

## ライセンス

MIT
