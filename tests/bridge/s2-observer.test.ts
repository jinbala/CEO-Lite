import { setImmediate } from 'node:timers/promises';
import { EventDispatcher, LoggerLevel } from '@larksuiteoapi/node-sdk';
import { describe, expect, it, vi } from 'vitest';

type Role = 'T1' | 'T2';
type ConnectionSignal = 'open' | 'close';
interface EventSample {
  role: Role;
  receivedAt: number;
  eventDigest: string | null;
  ackMs: number;
}
interface ObserverModule {
  createStats(): {
    recordEvent(sample: EventSample): number;
    markConnection(role: Role, signal: ConnectionSignal): void;
    snapshot(): unknown;
  };
  createAckHandler(
    role: Role,
    key: Buffer,
    publish: (sample: EventSample & { type: 'event'; at: number }) => void,
    accepting?: () => boolean,
  ): (event: unknown) => object;
  registerObserverEvents(
    dispatcher: EventDispatcher,
    ack: (event: unknown) => object,
  ): EventDispatcher;
  classifyConnectionLog(args: unknown): ConnectionSignal | null;
  adminAction(
    req: { method: string; url: string; headers: Record<string, string> },
    address: string,
  ): 'report' | 'stop' | null;
}

const {
  createStats,
  createAckHandler,
  classifyConnectionLog,
  registerObserverEvents,
  adminAction,
} = await vi.importActual<ObserverModule>('../../tools/setup/s2-observer.mjs');
const receivedAt = Date.UTC(2026, 0, 1);

describe('S-2 observer statistics', () => {
  it('reports an empty window without implying a connection or zero ACK latency', () => {
    expect(createStats().snapshot()).toEqual({
      overall: {
        total: 0,
        duplicates: 0,
        missingEventId: 0,
        disconnects: 0,
        recoveries: 0,
        ackMs: { mean: null, p50: null, p95: null, max: null },
      },
      byApp: Object.fromEntries(
        ['T1', 'T2'].map((role) => [
          role,
          {
            total: 0,
            duplicates: 0,
            missingEventId: 0,
            disconnects: 0,
            recoveries: 0,
            connection: 'never_connected',
            lastReceivedAt: null,
            ackMs: { mean: null, p50: null, p95: null, max: null },
          },
        ]),
      ),
    });
  });

  it('uses nearest-rank P50/P95 and pools uneven application samples', () => {
    const stats = createStats();
    for (let ackMs = 20; ackMs > 0; ackMs--) {
      stats.recordEvent({
        role: ackMs === 20 ? 'T2' : 'T1',
        receivedAt,
        eventDigest: `digest-${ackMs}`,
        ackMs,
      });
    }
    expect(stats.snapshot()).toMatchObject({
      overall: { total: 20, ackMs: { mean: 10.5, p50: 10, p95: 19, max: 20 } },
      byApp: {
        T1: { total: 19, ackMs: { mean: 10, p50: 10, p95: 19, max: 19 } },
        T2: { total: 1, ackMs: { mean: 20, p50: 20, p95: 20, max: 20 } },
      },
    });
  });

  it('counts every later delivery per app, without comparing absent IDs', () => {
    const stats = createStats();
    const eventDigest = 'example-digest-that-must-not-be-in-report';
    for (const role of ['T1', 'T2', 'T1', 'T1'] as const) {
      stats.recordEvent({ role, eventDigest, receivedAt, ackMs: 0 });
    }
    for (const offset of [1, 2]) {
      stats.recordEvent({
        role: 'T1',
        eventDigest: null,
        receivedAt: receivedAt + offset,
        ackMs: 0,
      });
    }
    const report = stats.snapshot();
    expect(report).toMatchObject({
      overall: { total: 6, duplicates: 2, missingEventId: 2 },
      byApp: {
        T1: {
          total: 5,
          duplicates: 2,
          missingEventId: 2,
          lastReceivedAt: '2026-01-01T00:00:00.002Z',
        },
        T2: { total: 1, duplicates: 0, missingEventId: 0 },
      },
    });
    expect(JSON.stringify(report)).not.toContain(eventDigest);
  });

  it('counts state transitions, not startup failure or repeated signals', () => {
    const stats = createStats();
    for (const signal of ['close', 'open', 'open', 'close', 'close', 'open', 'close'] as const) {
      stats.markConnection('T1', signal);
    }
    stats.markConnection('T2', 'open');
    expect(stats.snapshot()).toMatchObject({
      overall: { disconnects: 2, recoveries: 1 },
      byApp: {
        T1: { disconnects: 2, recoveries: 1, connection: 'disconnected' },
        T2: { disconnects: 0, recoveries: 0, connection: 'connected' },
      },
    });
  });
});

describe('S-2 observer offline boundaries', () => {
  it('registers message events only; SDK 1.57.0 WS does not support card-action callbacks', async () => {
    const publish = vi.fn<(sample: EventSample) => void>();
    const dispatcher = registerObserverEvents(
      new EventDispatcher({ loggerLevel: LoggerLevel.error }),
      createAckHandler('T2', Buffer.alloc(32, 1), publish),
    );
    const response = await dispatcher.invoke(
      {
        schema: '2.0',
        header: { event_type: 'im.message.receive_v1', event_id: 'sdk-test-event' },
        event: {},
      },
      { needCheck: false },
    );
    expect(response).toEqual({});
    await setImmediate();
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'event',
        role: 'T2',
        eventDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      }),
    );

    const cardActionResponse = await dispatcher.invoke(
      {
        schema: '2.0',
        header: { event_type: 'card.action.trigger', event_id: 'card-action' },
        event: {},
      },
      { needCheck: false },
    );
    expect(cardActionResponse).toBe('no card.action.trigger event handle');
    await setImmediate();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('ACKs synchronously and publishes only redacted samples after returning', async () => {
    const publish = vi.fn<(sample: EventSample) => void>();
    const ack = createAckHandler('T1', Buffer.alloc(32, 1), publish);
    const id = 'raw-id-not-for-logging';
    const text = 'message-body-not-for-logging';
    expect(ack({ event_id: id, message: { content: text } })).toEqual({});
    expect(ack({ header: { event_id: id }, event: { text } })).toEqual({});
    expect(ack({ event_id: ' ', message: { content: text } })).toEqual({});
    expect(publish).not.toHaveBeenCalled();
    await setImmediate();
    expect(publish).toHaveBeenCalledTimes(3);
    const first = publish.mock.calls[0]?.[0];
    expect(first).toEqual({
      type: 'event',
      at: expect.any(Number),
      role: 'T1',
      receivedAt: expect.any(Number),
      eventDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      ackMs: expect.any(Number),
    });
    expect(first?.ackMs).toBeGreaterThanOrEqual(0);
    expect(publish.mock.calls[1]?.[0].eventDigest).toBe(first?.eventDigest);
    expect(publish.mock.calls[2]?.[0].eventDigest).toBeNull();
    const serialized = JSON.stringify(publish.mock.calls);
    expect(serialized).not.toContain(id);
    expect(serialized).not.toContain(text);
  });

  it('still ACKs without sampling while draining', async () => {
    const publish = vi.fn<(sample: EventSample) => void>();
    const ack = createAckHandler('T2', Buffer.alloc(32), publish, () => false);
    expect(ack({ event_id: 'after-cutoff' })).toEqual({});
    await setImmediate();
    expect(publish).not.toHaveBeenCalled();
  });

  it('accepts only the exact SDK 1.57.0 connection signals', () => {
    expect(classifyConnectionLog(['[ws]', 'ws connect success'])).toBe('open');
    expect(classifyConnectionLog(['[ws]', 'client closed'])).toBe('close');
    expect(classifyConnectionLog(['[ws]', 'ws client ready'])).toBeNull();
    expect(classifyConnectionLog(['[ws]', 'reconnect success'])).toBeNull();
    expect(classifyConnectionLog(['[ws]', 'received data saying client closed'])).toBeNull();
  });

  it('admits only the local report and explicit observer stop routes', () => {
    const host = '127.0.0.1:4321';
    const get = { method: 'GET', url: '/report', headers: { host } };
    const post = { method: 'POST', url: '/stop', headers: { host, 'x-s2-observer': 'stop' } };
    expect(adminAction(get, host)).toBe('report');
    expect(adminAction(post, host)).toBe('stop');
    expect(adminAction({ ...post, headers: { host } }, host)).toBeNull();
    expect(adminAction({ ...post, headers: { ...post.headers, origin: 'null' } }, host)).toBeNull();
    expect(adminAction({ ...get, headers: { host: 'example.invalid' } }, host)).toBeNull();
    expect(adminAction({ ...get, url: '/report?extra=yes' }, host)).toBeNull();
    expect(adminAction({ ...get, url: '/stop' }, host)).toBeNull();
    expect(adminAction({ ...post, url: '/stop-production' }, host)).toBeNull();
  });
});
