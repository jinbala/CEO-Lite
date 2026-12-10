# 全量库存模块（F2-13 ~ F2-18、EP-F2-05/06）

一个 ZIP（或多份 `库存全量_*_part-N.xlsx`）→ 逐片流式解析 → 结构校验 → SKC 汇总 + 需关注 SKU。
不写表、不碰网络、不保存旧快照；快照切换由调用方按 F2-14 处理，本模块只返回一份完整结果。

## 入口

```ts
parseInventoryZip(zipPath, { today, salesWindowDays }): Promise<InventoryParseResult>
parseInventoryBuffers(parts, { today, salesWindowDays }): Promise<InventoryParseResult>
```

- `zip.ts` 用 yauzl 逐条打开条目，一次只解压一个分片；`part-N.xlsx` 按文件名自然排序。
- `xlsx-stream.ts` 用 `ExcelJS.stream.xlsx.WorkbookReader` 逐行读取，调用方一次只持有一行
  （`getLastInventoryParseStats().retainedRowsMax` 应恒为 1，用于 EP-F2-05 观测）。
- 列名、requiredFields、dataCompletenessFields 只来自 `config/file-schemas.json` 的 `inventory`。

## 快照日期

优先取分片名 `库存全量_20261210_100510_part-1.xlsx` 里的日期；真实 ZIP 里的条目名只有
`part-1.xlsx`，因此回退到 ZIP 文件名 `库存全量_20261210_100510.zip`。多个分片日期不一致、
日期非法或晚于 `today` 都整份拒绝（F2-06）。

## 结构性错误（F2-13，整份拒绝，`report.ok=false`，返回空 aggregates/focusRows）

- `duplicate_sku`：SKU ID 在整批里重复（跨分片也算）。
- `skc_cross_shop`：同一 SKC 出现两个不同店铺；店铺为空的行不参与判定。
- `missing_column`：缺 `requiredFields ∪ dataCompletenessFields` 里的任一列。
- `negative_number`：任一整数列（数量字段）为负。
- `bad_file` / `bad_date` / `future_date` / `empty_file`：ZIP 或文件名不可用。

字段值缺失（`--`/空）不拒绝：该 SKC `dataComplete=false`，`missingFields` 列出在
`dataCompletenessFields` 里、且该 SKC 所有行都没给出值的字段名。

## 汇总口径（F2-15）

- 平台库存 = Σ(可用 + 已发货 + 待发货)，按 SKC 求和；不用“本地可用/本地在途”（A.5）。
- 日均销量 = 7 天销量合计 ÷ `salesWindowDays`（默认参数 7）。
- 可售天数 = 平台库存 ÷ 日均销量；日均销量为 0 时 `null`。
- SKC 货号、产品名、店铺、评分、评论数、上架天数、7 日/累计加购数取该 SKC 下**第一条非空值**。
- 缺货数量、平台建议备货量按 SKC 求和；`skuCount` 是该 SKC 的 SKU 行数。

## 需关注 SKU（F2-17）

本模块产生前两类，`reason` 写明原因（多条原因用 `；` 连接）：

1. `缺货数量 N > 0`
2. `平台库存为 0，30 天销量 N > 0`

第三类“所属 SKC 触发补货”由补货模块回填：`addRestockFocusReason(rows, restockSkcs)` 只给
已在 focus 清单里的行追加 `RESTOCK_FOCUS_REASON`；出现在补货清单里、但不满足前两类的 SKU
由补货模块自己写 T-03（本模块不保留全量 SKU 行，无法回填后补行）。

## 需求与实现的差异

- 项目未声明 `yazl`，测试用 Node `zlib` 自写最小 ZIP 写入器（`tests/inventory/fixtures.test.ts`），
  没有新增依赖。
- 真实分片文件名里没有批次日期（ZIP 条目为 `part-N.xlsx`），所以快照日期回退到 ZIP 文件名；
  文档 A.4 描述的 `库存全量_日期_时分秒_part-N.xlsx` 只适用于手工解压后的分片。
- 评分、评论数、上架天数属于整数/浮点口径，缺失时保留 `null`；`cart7d`/`cartTotal` 在
  `SkcAggregate` 里是 `number`（缺失按 0），与 `SkcSnapshot` 的类型约束保持一致。
