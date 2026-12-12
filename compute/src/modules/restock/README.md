# 补货与库存提醒模块（F3、EP-F3-01 ~ EP-F3-08）

输入 T-02 的 SKC 快照、T-01 的商品主数据和 T-11 的补货参数，输出补货清单、标记、数据不全清单
和过期判定。纯函数：不读表、不碰网络、不发消息，补货任务与 07:00 消息由调用方处理（F3-01、F3-15）。

## 入口

```ts
salesBand(sales7d, params): SalesBand
triggerDays(master, params): number
suggestedQuantity({ dailySales, platformStock, band, master, params }): number | null
marksFor({ stock, band, sellableDays, params }): MarkCode[]
calculateRestock({ snapshotDate, today, items, master, params, paramVersion? }): RestockResult
paramsFromRows(rows, defaults): RestockParams
orderForMessage(items, maxItems): RestockItem[]
```

## 规则与实现位置

| 规则 | 函数 |
| --- | --- |
| 日均销量 = 7 天销量 ÷ `salesWindowDays`（F3-05） | `evaluate.ts` 的 `dailySalesOf` |
| 档位：热销 ≥ `hotSalesThreshold`；稳定 ≥ `stableLowerBound`；观察 ≥ `observeLowerBound`；其余滞销（F3-06） | `band.ts` |
| 触发天数 = 单独补货周期或 `restockCycleDays` + `safetyDays`（F3-07） | `trigger.ts` |
| 有单独安全库存：平台库存 ≤ 该值就提醒，不受档位限制（F3-08） | `trigger.ts` 的 `shouldAlert` |
| 建议量 = ceil(目标天数 × 日均 − 平台库存)，目标天数 = 触发天数 + 备货天数（F3-09） | `suggest.ts` |
| 断货 / 积压 / 可能起量 / 质量风险 / 滞销 / 停止补货建议（F3-12） | `marks.ts` 的 `MARK_RULES` |
| 过期：快照距今 > `staleStockDays` 只返回过期判定（F3-03、INV-09） | `calculate.ts` |
| 数据不全进 `incomplete`，同一 SKC 只出现一次（F3-13、F3-16、INV-10） | `calculate.ts` |
| 消息前 N 条 + 排序：断货 → 热销 → 稳定 → 观察 → 滞销，同档按 SKC（F3-14） | `order.ts` |

加一条标记规则只需要在 `marks.ts` 里加一个判断函数并在 `MARK_RULES` 注册（EP-F3-02）。
代码里没有阈值常量，所有数字来自 `params`（F3-19、EP-F3-03）。

## 边界与约定

- 可售天数为未取整值参与判定，展示时才 `round2`；`dailySales` 为 0 时 `sellableDays` 为 `null`。
- 对外字段是 `suggestedQty: number | null`；`null` 表示没有建议，`0` 是有效的计算结果（INV-06）。
  零销量被单独安全库存触发时，仍给出人工决定数量的提示，并保留不建议补货的原因（F3-09、F3-10）。
- 重复 SKC 以输入里的第一条为准；`master` 重复时同样取第一条。
- `incomplete` 按 SKC 升序，`allItems` 按 `order.ts` 的稳定顺序，便于测试与对比。
- 快照日期或今天非法时 `diffDays` 抛错，不返回"看起来正常"的空清单。
- `paramVersion` 是形参但 `RestockResult` 没有该字段：参数版本由调用方写 T-02/T-03（F2-14）。

## 与需求文档的差异（需要确认）

1. `qualityRiskReviewCountInclusive`（默认 `false`）在需求里没有定义。F3-10 写"评论数 ≥ 5"，
   本实现固定用 `≥`，该参数目前不参与计算，语义待确认。
2. F3-08 要求"有单独安全库存的 SKC 不受档位限制"，F3-10 写"滞销档不建议补货"，AC-F3-1 又写
   "滞销的都不出现"。本实现按 F3-08 处理：有单独安全库存且库存触发的滞销 SKC 仍列出，
   `suggestedQty` 为 `null`、标 `slowMoving`/`stopRestock`，原因写"滞销，不建议补货"；
   没有单独安全库存的滞销 SKC 不出现（符合 AC-F3-1 的构造数据场景）。
3. F3-09 说"单独安全库存的无档位 SKC 用 3 天备货"，但档位由销量决定、安全库存不改变档位。
   本实现按档位取备货天数（热销 4、其它 3）：只影响同时命中热销阈值的安全库存 SKC。

## 旧版计算对照（F3-18、AC-F3-6）

`tests/restock/calculate.test.ts` 的基线由相邻旧项目 `CEO-Agent-System-Spec-v3` 提交
`85560f05634ee07fcf5e0bfaba799362befeee0c` 的 `apps/server/src/inventory.ts` 生成：执行其中
第 7–35、464–700 行的规则与纯计算（用桩替代未参与比对的 `stableUuid`）。用同一批 10 个 SKC、
每个 SKC 一个 SKU、默认参数和无历史操作比对，日均销量、可售天数按本模块的两位小数展示口径对齐。
测试不依赖旧项目目录。此批次的差异：

- 旧版会列出只有断货标记的观察档；本模块按 F3-07 在没有单独安全库存时只提醒热销、稳定档。
- 评论数达到阈值且评分低于阈值时，旧版以 `0` 表示不建议补货，本模块用 `null` 并标记停止补货。
- 旧版只对大于 `0` 的评分判定质量风险；本模块按 F3-10，对数据完整的 `0` 分同样抑制建议量。

该用例不把旧版紧急程度排序、本地库存/SKU 分摊、历史操作或分组当作 F3 提醒契约；也不代替
F3 新增的主数据、过期与缺失字段测试。

## 07:00 调用方待修（仅核对，未改工作流）

- `/restock/calc` 返回 `suggestedQty`；F3 的「组织消息」当前读取 `item.suggestedQuantity`，
  所以有效数值也显示为 `-`。调用方应读 `item.suggestedQty`，只为 `null`/缺失显示占位，保留 `0`。
- 「发补货消息」直接连到「建补货任务」，未经过「准备补货任务」；准备节点还重复设置 `action`，
  后一个值覆盖了 `create`。F3 没有先查询未完成补货任务，任务子流程也没有更新标题/描述的分支。
  F3-15 应由调用方通过 M-05 落实：查到未完成任务就按原 GUID 更新，沿用时注明原日期；确认没有才
  新建，描述写视图链接，截止时刻取 T-11。计算模块不发消息或创建任务。
