# discord-bot-worker 仕様書

Cloudflare Workers + Durable Objects で Discord Bot の Gateway 接続を永続的に維持するプロジェクト。

---

## アーキテクチャ概要

```mermaid
graph TD
    A[Cron Trigger<br>毎分実行] -->|keepalive| B[Worker<br>index.ts]
    C[HTTP Request] -->|/start /stop /status| B
    B -->|DO stub| D[Durable Object<br>DiscordGateway]
    D <-->|WebSocket| E[Discord Gateway<br>v10]
    D -->|Alarm<br>30秒ごと| D
```

| レイヤー | 役割 |
|---|---|
| **Worker** (`src/index.ts`) | HTTP / Cron エントリポイント。DO へリクエストを転送 |
| **Durable Object** (`src/gateway.ts`) | Discord Gateway への WebSocket 接続を保持・管理 |
| **Cron Trigger** | 1 分ごとに DO を keepalive し、接続断を検知して再接続 |
| **Alarm** | DO 内部で 30 秒ごとに自己ヘルスチェック |

---

## ファイル構成

```
discord-bot-worker/
├── src/
│   ├── index.ts          # Worker エントリポイント
│   └── gateway.ts        # DiscordGateway Durable Object
├── wrangler.toml          # Wrangler 設定
├── tsconfig.json
└── package.json
```

---

## Worker (`src/index.ts`)

### HTTP エンドポイント

| パス | メソッド | 説明 |
|---|---|---|
| `/start` | GET | Gateway 接続を開始。`DISCORD_TOKEN` を DO に渡す |
| `/stop` | GET | 接続を切断し、セッション情報をクリア |
| `/status` | GET | 接続状態・session_id・seq を JSON で返す |

### Cron ハンドラ (`scheduled`)

- **スケジュール**: `* * * * *`（毎分）
- DO の `/keepalive` を呼び出し、接続が切れていれば再接続を試みる

---

## Durable Object (`src/gateway.ts` — `DiscordGateway`)

### 責務

1. Discord Gateway v10 への WebSocket 接続の確立・維持
2. IDENTIFY / RESUME によるセッション管理
3. Heartbeat の送受信（Discord が指定する間隔）
4. 接続断時の自動再接続（ジッター付き 1〜5 秒遅延）
5. Alarm による自己回復（30 秒間隔）

### 永続化データ（`state.storage`）

| キー | 型 | 説明 |
|---|---|---|
| `session_id` | `string` | Discord セッション ID |
| `seq` | `number` | 最後に受信したシーケンス番号 |
| `resume_gateway_url` | `string` | RESUME 用の Gateway URL |
| `token` | `string` | Bot トークン |

### Gateway opcodes ハンドリング

| Opcode | 名前 | 処理内容 |
|---|---|---|
| 10 | `HELLO` | Heartbeat 開始 → RESUME or IDENTIFY 送信 |
| 11 | `HEARTBEAT_ACK` | ACK フラグを更新 |
| 1 | `HEARTBEAT` | Discord からの即時 Heartbeat 要求に応答 |
| 0 | `DISPATCH` | `READY` / `RESUMED` / その他イベントの処理 |
| 7 | `RECONNECT` | 接続を閉じて再接続 |
| 9 | `INVALID_SESSION` | resumable なら再接続、不可なら IDENTIFY からやり直し |

### DISPATCH イベント

| イベント | 処理 |
|---|---|
| `READY` | `session_id`, `resume_gateway_url` を永続化 |
| `RESUMED` | ログ出力 |
| その他 | ログ出力（今後のイベントハンドラ拡張ポイント） |

### 再接続ロジック

- **再接続可能** な close code → セッション情報を保持して RESUME を試みる
- **再接続不可** な close code (`4004, 4010, 4011, 4012, 4013, 4014`) → セッションをクリア
- **致命的** な close code (`4004` 認証失敗, `4014` 不正 Intent) → 再接続しない

### Zombie 接続検知

Heartbeat ACK が返ってこない場合、zombie 接続と判断して `close(4000)` で切断 → 再接続

---

## 設定 (`wrangler.toml`)

```toml
name = "discord-bot-worker"
main = "src/index.ts"
compatibility_date = "2025-01-01"
compatibility_flags = ["nodejs_compat"]

[durable_objects]
bindings = [
  { name = "DISCORD_GATEWAY", class_name = "DiscordGateway" }
]

[[migrations]]
tag = "v1"
new_sqlite_classes = ["DiscordGateway"]

[triggers]
crons = ["* * * * *"]
```

---

## 環境変数 / シークレット

| 名前 | 種別 | 説明 |
|---|---|---|
| `DISCORD_TOKEN` | Secret | Discord Bot トークン（`wrangler secret put` で設定） |

---

## 今後の拡張ポイント

- [ ] **Intents の設定** — 現在 `intents: 0`。必要なイベントに合わせてビットフラグを設定
- [ ] **イベントハンドラ** — `MESSAGE_CREATE`, `INTERACTION_CREATE` 等の処理
- [ ] **スラッシュコマンド登録** — `PUT /applications/{app_id}/commands` スクリプト
- [ ] **Discord REST API ユーティリティ** — メッセージ送信、応答など
- [ ] **Rate Limit 対応** — REST API 呼び出し時の 429 ハンドリング
- [ ] **再接続のバックオフ改善** — `setTimeout` → Alarm ベースへの移行
