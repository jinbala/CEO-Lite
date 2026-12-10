# 追溯矩阵（Z-05）

需求编号 → 代码/工作流 → 测试 → 验收（AC）。每期结束必须 100% 覆盖本期需求。

| 需求 | 代码或工作流 | 测试 | AC |
|---|---|---|---|
| E-01/E-02 分层 | `compute/`、`bridge/`、`workflows/` | `tools/check-architecture.mjs` | 架构检查通过 |
| E-06 统一数据访问 | `config/file-schemas.json` | `tests/core/config.test.ts` | 配置校验 |
| E-11 契约 | `docs/contracts/` | 各模块 schema 校验测试 | 契约校验 |
| E-22 超时重试 | `compute/src/core/errors.ts` | 待补 | — |
| X-11 状态接口 | `compute/src/core/state/store.ts` | `tests/core/state.test.ts` | 重启不丢、CAS 只生效一次 |
| F3-20 参数默认值 | `config/params.default.json` | `tests/core/config.test.ts` | 默认值齐全 |
| G-01 时区 | `compute/src/core/time.ts` | `tests/core/time.test.ts` | 周界、跨月 |
| G-05 密钥 | `config/.env.example`、`tools/check-architecture.mjs` | 架构检查密钥扫描 | 密钥不进 Git |

> 本表随模块推进补齐；未列出的需求视为未完成（Z-05）。
