# 模型用量与额度模块（M-10、F7-16 ~ F7-21、INV-11）

纯函数：算一次调用的费用、维护当日次数与当月累计、给出允许/拒绝判定。不写表、不调模型。

## 入口

```ts
isPeakTime(at, peakWindows): boolean
computeCost(usage, pricing, at): number
rollover(state, at): UsageState
evaluateUsage({ usage, pricing, at, state, dailyLimit, warnBudget, pauseBudget, kind }): {
  decision: UsageDecision;
  nextState: UsageState;
}
```

`ModelUsage`、`ModelPricing`、`UsageDecision` 来自 `compute/src/core/types.ts`。

## 高峰与非高峰（F7-17）

- 按北京时间判断；只有周一至周五算工作日（`core/time.ts` 的 `weekday`，0 是周日）。
- 窗口由 `pricing.peakWindows` 传入，按 `[start, end)` 判定：
  `09:00` 算高峰、`12:00` 不算；`14:00` 算高峰、`18:00` 不算。
- 非高峰对所有 token 单价乘 `pricing.offPeakMultiplier`（“其余时段减半”）。
- 费用 =（命中 token × 命中单价 + 未命中 token × 未命中单价 + 输出 token × 输出单价）÷ 100 万，
  再乘时段系数，保留 6 位小数。
- 参考：输入 5,000 / 输出 1,000、全高峰无命中 = 0.018 元（F7-21 的估算）。

## 额度判定（F7-19、F7-20）

- 判定前先 `rollover`：跨日（北京时间）清零当日次数，跨月清零月累计。
- `kind = 'chat'` 时依次判断：当日次数 ≥ `dailyLimit` → `dailyLimit`；
  否则本次费用会把月累计推到 `pauseBudget` 及以上 → `monthlyBudget`。
- `kind = 'weekly' | 'alert'` 不受日上限和暂停线影响（周报、告警保留），但仍计入次数与月累计。
- 被拒绝的调用视为没有发生：`nextState` 的次数与月累计不变；`decision.cost` 仍按传入用量给出。
- 月累计到 `warnBudget` 时 `decision.warnBudget = true`，不影响是否允许。
- 是否允许只看 `decision.allowed`；理由用 `decision.reason` 区分。

## 不变量

- INV-11：月累计等于当月各次被允许调用费用之和（每次累加后保留 6 位小数，误差不超过
  `次数 × 1e-6`）；日上限只拒绝对话类。属性测试在 `tests/usage/usage.property.test.ts`。

## 需求与实现的差异

- F7-17 写“不含法定节假日”，但本模块没有节假日日历输入，目前只按周一至周五判断；
  需要节假日时由调用方把节假日窗口从配置里去掉，或后续给 `isPeakTime` 增加日历参数。
- 阈值（150 次/天、80 元、100 元）不写在模块里：`dailyLimit`、`warnBudget`、`pauseBudget`
  都由调用方（配置）传入。
