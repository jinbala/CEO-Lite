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
| F2-02/04~F2-12 导入解析 | `compute/src/modules/import/` | `tests/import/*.test.ts` | AC-F2-1、AC-F2-3 |
| E-14 文件类型注册表 | `config/file-schemas.json` | `tests/import/parse.test.ts` | 新增类型只改配置+解析器 |
| F2-13~F2-18 库存汇总 | `compute/src/modules/inventory/` | `tests/inventory/*.test.ts` | AC-F2-4、AC-F2-5 |
| INV-03 SKU ID 往返 | `compute/src/modules/inventory/parse.ts` | `tests/inventory/inventory.test.ts` | 前导零/长 ID 原样保留 |
| INV-04 汇总守恒 | `compute/src/modules/inventory/parse.ts` | `tests/inventory/inventory.property.test.ts` | 属性测试 |
| INV-01/02 导入幂等与顺序 | `compute/src/modules/import/` | `tests/import/properties.test.ts` | 重复导入、导出日期比较 |
| F3-01~F3-20 补货计算 | `compute/src/modules/restock/` | `tests/restock/*.test.ts` | AC-F3-1~AC-F3-4 |
| INV-06/07/09 补货不变量 | `compute/src/modules/restock/calculate.ts` | `tests/restock/properties.test.ts` | 属性测试 |
| EP-F3-06 性能 | `compute/src/modules/restock/` | `tests/restock/real-data.test.ts` | 8,012 SKC 9.1 ms |
| M-10/F7-19/20 用量与额度 | `compute/src/modules/usage/` | `tests/usage/*.test.ts` | AC-F7-6、INV-11 |
| F9-08 看门狗判断 | `compute/src/modules/watchdog/` | `tests/watchdog/watchdog.test.ts` | AC-F9-2 |
| F5-02 周报数字 | `compute/src/modules/weekly/` | `tests/weekly/*.test.ts` | AC-F5-2、AC-F5-3、INV-16 |

> 本表随模块推进补齐；未列出的需求视为未完成（Z-05）。
