/** 看门狗判断的类型（F9-08、EP-F9-02）。 */

export interface HealthCheck {
  name: string;
  ok: boolean;
}

export interface WatchdogState {
  consecutiveFailures: number;
  alerting: boolean;
}

export interface EvaluateWatchdogInput {
  checks: HealthCheck[];
  state: WatchdogState;
  /** 连续异常到多少次告警；不传用 DEFAULT_ALERT_AFTER_FAILURES。 */
  alertAfterFailures?: number;
}
