# 桥接进程（F6）

只做接入：过滤、去重、应答、转发，不含业务逻辑（EP-F6-01）。

## 做什么

- 为 A、B、C 三个应用各开一条出站长连接，每应用一条（F6-01）。应用清单来自 `config/roles.yaml` 的 `app` 字段，加角色只加配置（EP-F6-04）。
- 订阅 `im.message.receive_v1` 与 `card.action.trigger`（F6-03）。
- 只处理用户本人、只处理单聊与卡片点击（G-02，`shouldHandle`）。
- 收到事件立刻返回（不 await 转发结果，3 秒硬性应答，F6-04 / EP-F6-07），后台按 `event_id` 去重后转给本机 n8n（F6-05）。
- 转发失败最多重试 3 次并退避（首次 + 3 次重试），仍失败写结构化日志并调用计算模块 `/alert`。
- 断线自动重连并指数退避，上限 60 秒；断线超过 2 分钟发一次告警，恢复后再发一条（F6-07）。

## 文件

| 文件 | 职责 |
|---|---|
| `src/main.ts` | 进程入口：装配连接、healthz（8791）、信号处理 |
| `src/events.ts` | 纯函数：`normalizeEvent`、`shouldHandle`、`buildForwardPayload`、`dedupeKey`、`decideDedupe`、`backoffDelay`、`summarizeTextForLog` |
| `src/handler.ts` | 单个事件的处理流程：判重 → 记状态 → 异步转发，带 3 秒应答上限 |
| `src/forwarder.ts` | 转发到 n8n，失败重试与退避 |
| `src/state-client.ts` | 计算模块 `/state/*` 客户端（X-11） |
| `src/connection.ts` | 连接状态、断线告警与恢复通知 |
| `src/health.ts` | `/healthz` 快照与 HTTP server |
| `src/config.ts` | 从 `config/roles.yaml` + 环境变量装配配置 |
| `src/lark.ts` | `@larksuiteoapi/node-sdk` 长连接（WSClient + EventDispatcher） |

## 环境变量

| 变量 | 说明 |
|---|---|
| `FEISHU_APP_{A,B,C}_ID` / `_SECRET` | 各角色自己的应用凭证（F6-02、F6-10） |
| `OWNER_OPEN_IDS` | 用户本人 open_id，逗号分隔（G-02） |
| `N8N_BRIDGE_WEBHOOK_URL` | 本机 n8n 转发地址 |
| `N8N_TIMEOUT_MS` | 单次转发超时 |
| `BRIDGE_SHARED_TOKEN` | 转发时写入 `x-bridge-token`；未配置则不带该头 |
| `BRIDGE_HEALTH_PORT` | `/healthz` 端口，默认 8791 |
| `COMPUTE_HOST` / `COMPUTE_PORT` / `COMPUTE_AUTH_TOKEN` | 计算模块地址与令牌 |
| `ALERT_WEBHOOK_URL` | 断线等运维告警 |
| `CONFIG_DIR` | 配置目录，默认 `./config` |
| `LOG_LEVEL` | 日志级别 |

不写死任何应用 ID、密钥、URL。

## 与其他模块的约定

- **状态接口（X-11）**：`POST {COMPUTE}/state/get`，请求 `{key}`；返回 `{value}`（或 `{entry:{value}}`）。`POST {COMPUTE}/state/put`，请求 `{key, value, ttlSeconds}`。鉴权用 `authorization: Bearer <COMPUTE_AUTH_TOKEN>`。去重键为 `event:<event_id>`，TTL 7 天。
- **告警接口**：`POST {COMPUTE}/alert`，请求 `{message, ...fields}`；返回 404/501 时只记日志（接口可缺）。
- **转发契约**：`docs/contracts/bridge-event.schema.json`，运行时用 zod 校验同形。携带 `x-bridge-token` 供 n8n 校验来源。
- **`/healthz`**：`GET /healthz` → `{"ok":true,"apps":{"A":{"connected":true,"lastEventAt":"..."}}}`，供看门狗（F9-08）判断。

## 运行

```bash
npm run build && npm run start:bridge     # 生产
npx vitest run tests/bridge               # 单测
```

## 已知取舍

- SDK 没有公开的连接状态事件，断线状态由 `start()` 结果 + SDK 日志归类（`classifySdkLog`）推断，是启发式；真实断线以 SDK 自身重连为准。
- 计算模块不可用时去重状态查不到，桥接选择放行并告警（至少送达一次），此时可能重复转发，需要 n8n 侧按 `eventId` 幂等。
