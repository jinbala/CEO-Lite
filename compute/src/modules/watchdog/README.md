# 看门狗判断模块（F9-07、F9-08、F9-10、EP-F9-02）

服务器本机定时任务每 5 分钟跑一次，把检查结果交给这里的纯函数，决定这次要不要告警、
要不要发恢复消息。不落盘、不发消息；发送由 deploy 脚本经 M-09 完成。

## 入口

```ts
evaluateWatchdog({ checks, state, alertAfterFailures? }): {
  state: WatchdogState;
  action: 'none' | 'alert' | 'recover';
}
diskBelowThreshold(availableGb, thresholdGb): boolean
DEFAULT_ALERT_AFTER_FAILURES // 2
```

## 判定规则

- 全部检查项 `ok` 才算正常；`checks` 为空视为“没能确认健康”，按异常累计（失败安全）。
- 异常：`consecutiveFailures + 1`；达到阈值且当前不在告警态 → `action = 'alert'`，
  并把 `alerting` 置为 `true`（同一项异常只发一次，F9-07）。
- 已在告警态时继续异常：只累计次数，`action = 'none'`，不再重复发。
- 恢复正常：`consecutiveFailures` 清零；原来在告警态 → `action = 'recover'` 并清 `alerting`；
  原来不在告警态 → `action = 'none'`。
- 恢复后再次异常从 1 重新累计，要再连续 2 次才重新告警。

## 阈值

- “连续 2 次”是 F9-08 的规则，放在 `DEFAULT_ALERT_AFTER_FAILURES`；
  入口允许用 `alertAfterFailures` 覆盖，测试用更小的值验证计数逻辑，模块里不出现散落的数字。
- 磁盘阈值由调用方传入（F9-10 的 20 GB 在部署配置里）：严格小于才算低于。

## 需求与实现的差异

- F9-08 的“每 5 分钟”和告警群 Webhook 是 deploy 脚本的事，不在本模块。
- 检查项名称只是标签，数量与内容由调用方决定（n8n 健康地址 + 计算模块 `/healthz`）。
