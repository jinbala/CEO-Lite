/** 看门狗判断：连续异常才告警、恢复后再发一条（F9-07、F9-08、F9-10）。 */

import type { EvaluateWatchdogInput, HealthCheck, WatchdogState } from './types.js';

/** 连续异常多少次才告警（F9-08 的“连续 2 次”）；调用方可用 alertAfterFailures 覆盖。 */
export const DEFAULT_ALERT_AFTER_FAILURES = 2;

export type WatchdogAction = 'none' | 'alert' | 'recover';

/** 没有任何检查项时视为“未能确认健康”，按异常累计（失败安全）。 */
function allHealthy(checks: HealthCheck[]): boolean {
  return checks.length > 0 && checks.every((check) => check.ok);
}

export function evaluateWatchdog(input: EvaluateWatchdogInput): {
  state: WatchdogState;
  action: WatchdogAction;
} {
  const threshold = input.alertAfterFailures ?? DEFAULT_ALERT_AFTER_FAILURES;

  if (allHealthy(input.checks)) {
    return {
      state: { consecutiveFailures: 0, alerting: false },
      action: input.state.alerting ? 'recover' : 'none',
    };
  }

  const consecutiveFailures = input.state.consecutiveFailures + 1;
  const shouldAlert = !input.state.alerting && consecutiveFailures >= threshold;
  return {
    state: {
      consecutiveFailures,
      alerting: input.state.alerting || shouldAlert,
    },
    action: shouldAlert ? 'alert' : 'none',
  };
}

/** 磁盘剩余空间是否低于阈值；正好等于阈值不算“低于”（F9-10）。 */
export function diskBelowThreshold(availableGb: number, thresholdGb: number): boolean {
  return availableGb < thresholdGb;
}
