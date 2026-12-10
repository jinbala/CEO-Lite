import { describe, expect, it } from 'vitest';
import type { BridgePayload } from '../../bridge/src/events.js';
import { createForwarder } from '../../bridge/src/forwarder.js';
import { createBridgeHandler } from '../../bridge/src/handler.js';
import type { StateClient } from '../../bridge/src/state-client.js';
import { createLogger } from '../../compute/src/core/logger.js';

const OWNER = 'ou_owner';
const logger = createLogger({ module: 'test', sink: () => undefined });

class MemoryState implements StateClient {
  readonly entries = new Map<string, unknown>();

  async get(key: string): Promise<unknown> {
    return this.entries.get(key);
  }

  async put(key: string, value: unknown): Promise<void> {
    this.entries.set(key, value);
  }
}

function rawMessage(
  eventId: string,
  overrides: { openId?: string; chatType?: string } = {},
): unknown {
  return {
    schema: '2.0',
    header: { event_id: eventId, event_type: 'im.message.receive_v1' },
    event: {
      sender: { sender_id: { open_id: overrides.openId ?? OWNER } },
      message: {
        chat_id: 'oc_chat',
        chat_type: overrides.chatType ?? 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: '补货建议' }),
      },
    },
  };
}

function payloadFixture(overrides: Partial<BridgePayload> = {}): BridgePayload {
  return {
    eventId: 'evt_forward',
    type: 'message',
    appRole: 'A',
    openId: OWNER,
    chatId: 'oc_chat',
    text: '补货建议',
    receivedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

describe('createBridgeHandler', () => {
  it('转发慢 5 秒也不拖住应答，3 秒内返回（F6-04、EP-F6-07）', async () => {
    let forwardFinished = false;
    const handler = createBridgeHandler({
      appRole: 'A',
      ownerOpenIds: [OWNER],
      state: new MemoryState(),
      logger,
      forward: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        forwardFinished = true;
        return { ok: true, attempts: 1, status: 200, error: null };
      },
    });

    const startedAt = Date.now();
    const outcome = await handler.handle(rawMessage('evt_slow'));
    const elapsed = Date.now() - startedAt;

    expect(outcome).toBe('forwarded');
    expect(elapsed).toBeLessThan(3000);
    expect(forwardFinished).toBe(false);

    await handler.pending();
    expect(forwardFinished).toBe(true);
  });

  it('同一 event_id 只转发一次（F6-05）', async () => {
    const forwarded: BridgePayload[] = [];
    const handler = createBridgeHandler({
      appRole: 'B',
      ownerOpenIds: [OWNER],
      state: new MemoryState(),
      logger,
      forward: async (payload) => {
        forwarded.push(payload);
        return { ok: true, attempts: 1, status: 200, error: null };
      },
    });

    expect(await handler.handle(rawMessage('evt_dup'))).toBe('forwarded');
    expect(await handler.handle(rawMessage('evt_dup'))).toBe('duplicate');
    await handler.pending();
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]?.eventId).toBe('evt_dup');
  });

  it('他人消息与群消息不转发', async () => {
    const forwarded: BridgePayload[] = [];
    const handler = createBridgeHandler({
      appRole: 'A',
      ownerOpenIds: [OWNER],
      state: new MemoryState(),
      logger,
      forward: async (payload) => {
        forwarded.push(payload);
        return { ok: true, attempts: 1, status: 200, error: null };
      },
    });

    expect(await handler.handle(rawMessage('evt_other', { openId: 'ou_other' }))).toBe('ignored');
    expect(await handler.handle(rawMessage('evt_group', { chatType: 'group' }))).toBe('ignored');
    expect(await handler.handle({ nonsense: true })).toBe('invalid');
    expect(forwarded).toHaveLength(0);
  });

  it('状态接口不可用时放行并告警，不丢消息', async () => {
    const alerts: string[] = [];
    const forwarded: BridgePayload[] = [];
    const brokenState: StateClient = {
      get: async () => {
        throw new Error('compute down');
      },
      put: async () => {
        throw new Error('compute down');
      },
    };
    const handler = createBridgeHandler({
      appRole: 'C',
      ownerOpenIds: [OWNER],
      state: brokenState,
      logger,
      alert: async (message) => {
        alerts.push(message);
      },
      forward: async (payload) => {
        forwarded.push(payload);
        return { ok: true, attempts: 1, status: 200, error: null };
      },
    });

    expect(await handler.handle(rawMessage('evt_state_down'))).toBe('forwarded');
    await handler.pending();
    expect(forwarded).toHaveLength(1);
    expect(alerts).toContain('bridge.state_unavailable');
  });

  it('转发最终失败时写日志并调用告警', async () => {
    const alerts: string[] = [];
    const handler = createBridgeHandler({
      appRole: 'A',
      ownerOpenIds: [OWNER],
      state: new MemoryState(),
      logger,
      alert: async (message) => {
        alerts.push(message);
      },
      forward: async () => ({ ok: false, attempts: 4, status: 500, error: 'HTTP 500' }),
    });

    await handler.handle(rawMessage('evt_forward_failed'));
    await handler.pending();
    expect(alerts).toContain('bridge.forward_failed');
  });
});

describe('createForwarder', () => {
  it('转发失败最多尝试 4 次：首次 + 3 次重试', async () => {
    let calls = 0;
    const forward = createForwarder({
      url: 'http://n8n.local/webhook/bridge',
      timeoutMs: 1000,
      logger,
      sleep: async () => undefined,
      fetchImpl: async () => {
        calls += 1;
        return new Response('boom', { status: 500 });
      },
    });

    const outcome = await forward(payloadFixture());
    expect(calls).toBe(4);
    expect(outcome.ok).toBe(false);
    expect(outcome.attempts).toBe(4);
    expect(outcome.status).toBe(500);
  });

  it('4xx 不重试', async () => {
    let calls = 0;
    const forward = createForwarder({
      url: 'http://n8n.local/webhook/bridge',
      timeoutMs: 1000,
      logger,
      sleep: async () => undefined,
      fetchImpl: async () => {
        calls += 1;
        return new Response('bad', { status: 400 });
      },
    });

    const outcome = await forward(payloadFixture());
    expect(calls).toBe(1);
    expect(outcome.attempts).toBe(1);
  });

  it('带 x-bridge-token；未配置共享口令时不带该头', async () => {
    const seen: Array<Record<string, string>> = [];
    const capture = async (
      _input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const headers = new Headers(init?.headers);
      seen.push({ token: headers.get('x-bridge-token') ?? '' });
      return new Response('ok', { status: 200 });
    };

    const withToken = createForwarder({
      url: 'http://n8n.local/webhook/bridge',
      token: 'shared-secret',
      timeoutMs: 1000,
      logger,
      fetchImpl: capture,
    });
    await withToken(payloadFixture());

    const withoutToken = createForwarder({
      url: 'http://n8n.local/webhook/bridge',
      timeoutMs: 1000,
      logger,
      fetchImpl: capture,
    });
    await withoutToken(payloadFixture());

    expect(seen[0]?.['token']).toBe('shared-secret');
    expect(seen[1]?.['token']).toBe('');
  });
});
