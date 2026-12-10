# 接口契约（E-11）

每个入口一份 JSON Schema，并在入口处按 Schema 校验；不兼容变更要升版本号。

| 契约文件 | 入口 | 说明 |
|---|---|---|
| `import-parse.schema.json` | `POST /import/parse`（X-01） | 店铺日汇总/平台利润/销量统计解析 |
| `inventory-summarize.schema.json` | `POST /inventory/summarize`（X-02） | 库存 ZIP 流式解析与整份替换 |
| `restock-calc.schema.json` | `POST /restock/calc`（X-03） | 补货提醒计算 |
| `weekly-numbers.schema.json` | `POST /weekly/numbers`（X-04） | 周报数字汇总 |
| `usage-record.schema.json` | `POST /usage/record`（X-05） | 模型用量记账与额度判定 |
| `feishu-token.schema.json` | `GET /feishu/token`（X-06） | 令牌获取 |
| `bitable.schema.json` | `POST /bitable/*`（X-07） | 表格读写统一入口 |
| `state.schema.json` | `POST /state/*`（X-11） | 键值状态 |
| `bridge-event.schema.json` | 桥接进程 → n8n Webhook | 消息与卡片点击转发 |
