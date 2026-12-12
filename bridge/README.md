# 桥接进程（F6）

只做接入：过滤、去重、应答、转发，不含业务逻辑（EP-F6-01）。

## 做什么

- 为 A、B、C 三个应用各开一条出站长连接，每应用一条（F6-01）。应用清单来自 `config/roles.yaml` 的 `app` 字段，加角色只加配置（EP-F6-04）。
- 订阅 `im.message.receive_v1` 与 `card.action.trigger`（F6-03）。
- 只处理用户本人、只处理单聊与卡片点击（G-02，`shouldHandle`）。
- 收到事件立刻返回（不 await 转发结果，3 秒硬性应答，F6-04 / EP-F6-07），后台按 `event_id` 去重后转给本机 n8n（F6-05）。当前卡片入口只接 M-07：用户本人点击且 `action.value` 含非空白 `key` 和 `yes` / `no` 时，回调直接返回 `处理中` toast；无效或非本人的点击不转发，返回空应答。
- 转发失败最多重试 3 次并退避（首次 + 3 次重试），仍失败写结构化日志并调用计算模块 `/alert`。
- 断线自动重连并指数退避，上限 60 秒；断线超过 2 分钟发一次告警，恢复后再发一条（F6-07）。

## 文件

| 文件 | 职责 |
|---|---|
| `src/main.ts` | 进程入口：装配连接、healthz（8791）、信号处理 |
| `src/events.ts` | 纯函数：`normalizeEvent`、`shouldHandle`、`buildForwardPayload`、`dedupeKey`、`decideDedupe`、`backoffDelay`、`summarizeTextForLog` |
| `src/handler.ts` | 过滤、即时卡片回执、后台事件去重与转发 |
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
- **转发契约**：`docs/contracts/bridge-event.schema.json`，M-07 使用 `#/$defs/confirmationCard`；运行时用 zod 校验。`action` 原样转发，携带 `x-bridge-token` 供 n8n 校验来源。
- **`/healthz`**：`GET /healthz` → `{"ok":true,"apps":{"A":{"connected":true,"lastEventAt":"..."}}}`，供看门狗（F9-08）判断。

### F1 待办查询（M-05 待接线，不由桥接查询）

“读取今日待办”指 M-05 通过配置的清单 ID 查询飞书任务清单「今日待办」，分页读完该清单的未完成任务；“今日”是清单名称，不按截止日期过滤。上游必须区分以下结果，不能把异常当成空列表，也不能回退到跨清单查询：

| 情况 | M-05 约定结果 |
|---|---|
| 读取成功（包含确实没有未完成任务） | `{ok:true, action:"query", count, tasks}`，无待办时 `count:0, tasks:[]`，对用户说“今日待办暂无未完成任务” |
| 清单 ID 未配置 / 已配置清单明确不存在 | `{ok:false, action:"query", error:"tasklist_not_configured"}` / `tasklist_not_found`，提示配置或修复清单，不建替代清单 |
| 无权限、限流重试后失败、接口/某页异常 | `{ok:false, action:"query", error:"task_query_failed"}`，提示读取失败，不把部分数据当成完整结果 |

当前 `[子] 任务` 查询的是通用 `tasks` 首页，未落实清单、分页及上述错误区分；需修改并部署 M-05 后，用真实清单和应用权限验收。

### F6 确认生命周期（M-07 / X-11 待接线）

- `处理中` 仅表示桥接收到合法点击，不表示卡片状态已变更或动作已执行。同一 `eventId` 在桥接去重；同一卡片的新 `eventId` 仍需转发，由 M-07 按卡片编号对完整 `pending` 状态值做 CAS（`/state/put` 的 `expected`），通过后才可执行确认动作；非 pending/不存在不执行，已确认或已驳回提示“已处理”。同一状态不能由无条件写覆盖。动作本身也要按卡片编号幂等，覆盖重试及进程重启。
- 定时流程每 10 分钟查可枚举的待确认记录，以卡片发出时间为准：`>=2h` 且 `<24h` 才提醒，每卡至多一次；`>=24h` 优先将 pending 原子改为 expired，不发提醒、不执行动作。点击入口也检查 24 小时截止，不依赖下一次扫描；过期是显式终态，不靠 TTL 删记录来代替。提醒去重、点击、过期须共享持久状态。
- 仓库当前的请求确认工作流只存 `status/at` 并设 TTL，结果工作流无条件写状态；X-11 HTTP 接口有单键 CAS，但没有待确认项的枚举接口。还需持久待确认索引或枚举接口、n8n 定时触发和 CAS 接线、飞书卡片更新与提醒、动作执行与活动日志。实际 toast 显示和耗时、跨重启点击以及线上定时行为均未验收。

## 运行

```bash
npm run build && npm run start:bridge     # 生产
npx vitest run tests/bridge               # 单测
```

## 已知取舍

- SDK 没有公开的连接状态事件，断线状态由 `start()` 结果 + SDK 日志归类（`classifySdkLog`）推断，是启发式；真实断线以 SDK 自身重连为准。
- 计算模块不可用时去重状态查不到，桥接选择放行并告警（至少送达一次），此时可能重复转发，需要 n8n 侧按 `eventId` 幂等。
