# 计算模块 HTTP 服务

对应需求第 4.2 节 X-01 ~ X-11。只依赖 Node 内置 `http`、`zod` 与已有的核心模块；每个入口都有 `docs/contracts/*.json` 契约，测试见 `tests/server/`。

| 路由 | 契约 |
|---|---|
| `POST /import/parse` | `import-parse.schema.json` |
| `POST /inventory/summarize` | `inventory-summarize.schema.json` |
| `POST /restock/calc` | `restock-calc.schema.json` |
| `POST /weekly/numbers` | `weekly-numbers.schema.json` |
| `POST /usage/record` | `usage-record.schema.json` |
| `GET /feishu/token` | `feishu-token.schema.json` |
| `POST /bitable/read`、`/bitable/upsert`、`/bitable/append` | `bitable.schema.json` |
| `POST /state/get`、`/state/put`、`/state/delete` | `state.schema.json` |
| `GET /healthz` | 无（供看门狗使用） |

## 约定

- 除 `GET /healthz` 外都必须带 `Authorization: Bearer <COMPUTE_AUTH_TOKEN>`；口令为空时进程启动即报错（G-03）。
- 请求体用 zod 校验，失败返回 400 并带 `error.fields[].path`；响应统一 JSON。
- 错误码映射：`bad_request` 400、`unauthorized` 401、`not_found` 404、`conflict` 409、`validation_failed` 422、`upstream_failed` 502、`internal` 500。
- 日志只记长度与摘要，不记密钥和正文（E-24）。
- 库存整份替换顺序：保存旧快照 → 写新行 → 切换 `inventory.currentSnapshotId` → 删旧行；中途失败时当前快照编号不变（F2-14、G-10）。
- `createApp(deps)` 的依赖全部可注入，测试用假实现，不发真实网络请求。

## 运行

```bash
npm run build
node dist/compute/src/server/main.js
```

只监听 `COMPUTE_HOST`（默认 `127.0.0.1`）；容器内使用 Compose 内网地址。
