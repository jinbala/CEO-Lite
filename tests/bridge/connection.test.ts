import { describe, expect, it } from 'vitest';
import {
  classifySdkLog,
  createConnectionTracker,
  DISCONNECT_ALERT_AFTER_MS,
  initialConnectionState,
} from '../../bridge/src/connection.js';

interface AlertRecord {
  message: string;
  fields: Record<string, unknown> | undefined;
}

function createHarness(): {
  tracker: ReturnType<typeof createConnectionTracker>;
  alerts: AlertRecord[];
  setNow: (value: number) => void;
} {
  let now = 0;
  const alerts: AlertRecord[] = [];
  const tracker = createConnectionTracker({
    appRole: 'A',
    clock: () => now,
    sendAlert: async (message, fields) => {
      alerts.push({ message, fields });
    },
  });
  return {
    tracker,
    alerts,
    setNow: (value: number) => {
      now = value;
    },
  };
}

describe('createConnectionTracker', () => {
  it('断线超过 2 分钟只告警一次（F6-07）', async () => {
    const { tracker, alerts, setNow } = createHarness();
    expect(DISCONNECT_ALERT_AFTER_MS).toBe(120_000);

    await tracker.markConnected();
    tracker.markDisconnected('ws_closed');

    setNow(60_000);
    expect(await tracker.tick()).toBe('none');
    expect(alerts).toHaveLength(0);

    setNow(121_000);
    expect(await tracker.tick()).toBe('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.message).toBe('bridge.connection_lost');

    setNow(300_000);
    expect(await tracker.tick()).toBe('none');
    expect(alerts).toHaveLength(1);
  });

  it('恢复后再发一条恢复通知，再次断线可以重新告警', async () => {
    const { tracker, alerts, setNow } = createHarness();
    await tracker.markConnected();
    tracker.markDisconnected('network');
    setNow(130_000);
    expect(await tracker.tick()).toBe('alert');

    await tracker.markConnected();
    expect(alerts.map((item) => item.message)).toEqual([
      'bridge.connection_lost',
      'bridge.connection_recovered',
    ]);

    tracker.markDisconnected('network_again');
    setNow(260_000);
    expect(await tracker.tick()).toBe('alert');
    expect(alerts).toHaveLength(3);
  });

  it('连接正常时不告警，并记录最后事件时间', async () => {
    const { tracker, alerts, setNow } = createHarness();
    await tracker.markConnected();
    setNow(500_000);
    tracker.recordEvent();
    expect(await tracker.tick()).toBe('none');
    expect(alerts).toHaveLength(0);
    expect(tracker.snapshot()).toMatchObject({
      connected: true,
      lastEventAt: new Date(500_000).toISOString(),
      disconnectedSince: null,
      alerted: false,
    });
  });

  it('初始状态是未连接，从未连上也会在 2 分钟后告警', async () => {
    const { tracker, alerts, setNow } = createHarness();
    expect(initialConnectionState(0).connected).toBe(false);
    setNow(120_000);
    expect(await tracker.tick()).toBe('alert');
    expect(alerts).toHaveLength(1);
  });
});

describe('classifySdkLog', () => {
  it('把重连成功、断开、普通日志分开', () => {
    expect(classifySdkLog('ws client connect success')).toBe('connected');
    expect(classifySdkLog('reconnect success')).toBe('connected');
    expect(classifySdkLog('ws closed by peer')).toBe('disconnected');
    expect(classifySdkLog('connect failed: timeout')).toBe('disconnected');
    expect(classifySdkLog('handling event im.message.receive_v1')).toBe('other');
  });
});
