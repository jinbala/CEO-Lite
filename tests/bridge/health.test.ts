import { describe, expect, it } from 'vitest';
import type { AppConnectionState } from '../../bridge/src/connection.js';
import { buildHealthSnapshot, startHealthServer } from '../../bridge/src/health.js';

function state(overrides: Partial<AppConnectionState> = {}): AppConnectionState {
  return {
    connected: true,
    lastEventAt: null,
    disconnectedSince: null,
    alerted: false,
    ...overrides,
  };
}

describe('buildHealthSnapshot', () => {
  it('输出 {ok, apps:{A:{connected,lastEventAt}}}，有应用断开则 ok=false（F9-08）', () => {
    const snapshot = buildHealthSnapshot([
      { role: 'A', state: state({ lastEventAt: '2026-12-10T00:00:00.000Z' }) },
      { role: 'B', state: state({ connected: false, disconnectedSince: 0 }) },
    ]);

    expect(snapshot.ok).toBe(false);
    expect(snapshot.apps['A']).toEqual({
      connected: true,
      lastEventAt: '2026-12-10T00:00:00.000Z',
    });
    expect(snapshot.apps['B']).toEqual({ connected: false, lastEventAt: null });
  });

  it('全部连接时 ok=true', () => {
    const snapshot = buildHealthSnapshot([{ role: 'C', state: state() }]);
    expect(snapshot.ok).toBe(true);
    expect(Object.keys(snapshot.apps)).toEqual(['C']);
  });
});

describe('startHealthServer', () => {
  it('GET /healthz 返回 200 JSON，其它路径 404', async () => {
    const server = await startHealthServer({
      port: 0,
      snapshot: () => buildHealthSnapshot([{ role: 'A', state: state() }]),
    });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/healthz`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { ok: boolean; apps: Record<string, unknown> };
      expect(body.ok).toBe(true);
      expect(body.apps['A']).toEqual({ connected: true, lastEventAt: null });

      const missing = await fetch(`http://127.0.0.1:${server.port}/nope`);
      expect(missing.status).toBe(404);
    } finally {
      await server.close();
    }
  });
});
