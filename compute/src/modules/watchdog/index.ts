/** 看门狗模块入口（F9-07、F9-08、F9-10、EP-F9-02）。 */

export type { EvaluateWatchdogInput, HealthCheck, WatchdogState } from './types.js';
export type { WatchdogAction } from './watchdog.js';
export { DEFAULT_ALERT_AFTER_FAILURES, diskBelowThreshold, evaluateWatchdog } from './watchdog.js';
