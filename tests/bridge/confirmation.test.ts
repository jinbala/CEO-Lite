import { setImmediate } from 'node:timers/promises';
import type { EventDispatcher } from '@larksuiteoapi/node-sdk';
import { describe, expect, it, vi } from 'vitest';
import { createBridgeHandler } from '../../bridge/src/handler.js';
import { createLarkConnection } from '../../bridge/src/lark.js';
import type { StateClient } from '../../bridge/src/state-client.js';
import { createLogger } from '../../compute/src/core/logger.js';

const { start } = vi.hoisted(() => ({
  start: vi.fn<(options: { eventDispatcher: EventDispatcher }) => Promise<void>>(),
}));
vi.mock('@larksuiteoapi/node-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@larksuiteoapi/node-sdk')>()),
  WSClient: class {
    start = start;
  },
}));

const OWNER = 'ou_owner';
const logger = createLogger({ module: 'test', sink: () => undefined });

function harness(entries = new Map<string, unknown>()) {
  const state: StateClient = {
    get: vi.fn(async (key: string) => entries.get(key)),
    put: vi.fn(async (key, value) => {
      entries.set(key, value);
    }),
  };
  const forward = vi.fn(async () => ({ ok: true, attempts: 1, status: 200, error: null }));
  const handler = createBridgeHandler({
    appRole: 'B',
    ownerOpenIds: [OWNER],
    state,
    forward,
    logger,
  });
  return { handler, state, forward };
}

function callback(eventId: string, choice: string, openId = OWNER) {
  return {
    schema: '2.0',
    header: { event_id: eventId, event_type: 'card.action.trigger' },
    event: {
      operator: { open_id: openId },
      context: { open_chat_id: 'oc_chat' },
      action: { tag: 'button', value: { key: 'confirm-1', choice } },
    },
  };
}

describe('F6 确认点击接入', () => {
  it('通过 SDK dispatcher 返回 toast，先应答，再查状态与后台转发', async () => {
    const { handler, state, forward } = harness();
    const connection = createLarkConnection({ appId: 'test', appSecret: 'test', logger });
    await connection.start({
      onMessage: async () => undefined,
      onCardAction: handler.handleCardAction,
    });
    const dispatcher = start.mock.lastCall?.[0].eventDispatcher;
    expect(dispatcher).toBeDefined();

    const click = callback('evt_yes', 'yes');
    const ack = await dispatcher?.invoke(click, { needCheck: false });
    expect(ack).toEqual({ toast: { type: 'info', content: '处理中' } });
    expect(state.get).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();

    await handler.pending();
    expect(forward).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        eventId: 'evt_yes',
        type: 'cardAction',
        appRole: 'B',
        openId: OWNER,
        chatId: 'oc_chat',
        action: click.event.action,
      }),
    );
  });

  it('忽略非本人和缺失/无效确认按钮，不读取状态、不转发', async () => {
    const { handler, state, forward } = harness();
    const { action: _action, ...incomplete } = callback('evt_missing', 'yes').event;
    const missing = { ...callback('evt_missing', 'yes'), event: incomplete };
    expect(handler.handleCardAction(callback('evt_other', 'yes', 'ou_other'))).toEqual({});
    expect(handler.handleCardAction(callback('evt_unknown', 'maybe'))).toEqual({});
    expect(handler.handleCardAction(missing)).toEqual({});
    await handler.pending();
    expect(state.get).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });

  it('同一投递去重且重建 handler 后仍去重，不吞同一卡片的新 eventId', async () => {
    const entries = new Map<string, unknown>();
    const initial = harness(entries);
    let finishRead: (value: unknown) => void = () => undefined;
    const read = new Promise<unknown>((resolve) => {
      finishRead = resolve;
    });
    vi.spyOn(initial.state, 'get').mockImplementation(() => read);
    const yes = callback('evt_yes', 'yes');
    initial.handler.handleCardAction(yes);
    initial.handler.handleCardAction(yes);
    await setImmediate();
    expect(initial.state.get).toHaveBeenCalledTimes(1);
    finishRead(undefined);
    await initial.handler.pending();
    expect(initial.forward).toHaveBeenCalledTimes(1);
    expect(initial.state.put).toHaveBeenCalledExactlyOnceWith(
      'event:evt_yes',
      expect.anything(),
      604800,
    );

    const afterRestart = harness(entries);
    afterRestart.handler.handleCardAction(yes);
    const no = callback('evt_no', 'no');
    afterRestart.handler.handleCardAction(no);
    await afterRestart.handler.pending();
    expect(afterRestart.forward).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        eventId: 'evt_no',
        action: no.event.action,
      }),
    );
  });
});
