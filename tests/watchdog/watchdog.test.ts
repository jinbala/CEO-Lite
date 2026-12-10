import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ALERT_AFTER_FAILURES,
  diskBelowThreshold,
  evaluateWatchdog,
  type WatchdogState,
} from '../../compute/src/modules/watchdog/index.js';

const HEALTHY_STATE: WatchdogState = { consecutiveFailures: 0, alerting: false };
const HEALTHY = [
  { name: 'n8n', ok: true },
  { name: 'compute', ok: true },
];
const BROKEN = [
  { name: 'n8n', ok: false },
  { name: 'compute', ok: true },
];

describe('evaluateWatchdog', () => {
  it('默认阈值就是 F9-08 的连续 2 次', () => {
    expect(DEFAULT_ALERT_AFTER_FAILURES).toBe(2);
  });

  it('1 次异常不告警', () => {
    const result = evaluateWatchdog({ checks: BROKEN, state: HEALTHY_STATE });
    expect(result.action).toBe('none');
    expect(result.state).toEqual({ consecutiveFailures: 1, alerting: false });
  });

  it('连续 2 次异常才告警，且只告警一次', () => {
    const first = evaluateWatchdog({ checks: BROKEN, state: HEALTHY_STATE });
    const second = evaluateWatchdog({ checks: BROKEN, state: first.state });
    expect(second.action).toBe('alert');
    expect(second.state).toEqual({ consecutiveFailures: 2, alerting: true });

    const third = evaluateWatchdog({ checks: BROKEN, state: second.state });
    expect(third.action).toBe('none');
    expect(third.state).toEqual({ consecutiveFailures: 3, alerting: true });
  });

  it('恢复后发一条，并把计数清零', () => {
    const alerting: WatchdogState = { consecutiveFailures: 5, alerting: true };
    const result = evaluateWatchdog({ checks: HEALTHY, state: alerting });
    expect(result.action).toBe('recover');
    expect(result.state).toEqual({ consecutiveFailures: 0, alerting: false });
  });

  it('未告警时恢复不发消息', () => {
    const result = evaluateWatchdog({
      checks: HEALTHY,
      state: { consecutiveFailures: 1, alerting: false },
    });
    expect(result.action).toBe('none');
    expect(result.state).toEqual({ consecutiveFailures: 0, alerting: false });
  });

  it('恢复后再次异常重新从 1 计数', () => {
    const recovered = evaluateWatchdog({
      checks: HEALTHY,
      state: { consecutiveFailures: 4, alerting: true },
    });
    const next = evaluateWatchdog({ checks: BROKEN, state: recovered.state });
    expect(next.action).toBe('none');
    expect(next.state).toEqual({ consecutiveFailures: 1, alerting: false });
  });

  it('任一检查项异常都算异常', () => {
    const result = evaluateWatchdog({
      checks: [
        { name: 'n8n', ok: true },
        { name: 'compute', ok: false },
      ],
      state: { consecutiveFailures: 1, alerting: false },
    });
    expect(result.action).toBe('alert');
  });

  it('没有检查项时按异常累计（失败安全）', () => {
    const result = evaluateWatchdog({ checks: [], state: HEALTHY_STATE });
    expect(result.state.consecutiveFailures).toBe(1);
  });

  it('阈值可由调用方覆盖', () => {
    const result = evaluateWatchdog({
      checks: BROKEN,
      state: HEALTHY_STATE,
      alertAfterFailures: 3,
    });
    expect(result.action).toBe('none');
    const second = evaluateWatchdog({
      checks: BROKEN,
      state: result.state,
      alertAfterFailures: 3,
    });
    expect(second.action).toBe('none');
    const third = evaluateWatchdog({
      checks: BROKEN,
      state: second.state,
      alertAfterFailures: 3,
    });
    expect(third.action).toBe('alert');
  });
});

describe('diskBelowThreshold', () => {
  it('严格低于阈值才告警', () => {
    expect(diskBelowThreshold(19.9, 20)).toBe(true);
    expect(diskBelowThreshold(20, 20)).toBe(false);
    expect(diskBelowThreshold(20.1, 20)).toBe(false);
  });

  it('磁盘为 0 时告警', () => {
    expect(diskBelowThreshold(0, 20)).toBe(true);
  });
});
