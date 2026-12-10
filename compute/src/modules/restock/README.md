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
- 建议量用"日均销量 ≤ 0 → null"，其余情况恒为非负整数（INV-06）。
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
4. F3-18/AC-F3-6 要求与旧项目 `apps/server/src/inventory.ts` 的 `calculateRestock` 做一致性用例，
   旧项目不在本仓库，无法逐条对照；目前只有真实数据跑通与属性测试覆盖。
