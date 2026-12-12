import { describe, expect, it } from 'vitest';
import {
  type BridgeEvent,
  backoffDelay,
  bridgePayloadSchema,
  buildForwardPayload,
  confirmationCardPayloadSchema,
  decideDedupe,
  dedupeKey,
  MAX_BACKOFF_MS,
  normalizeEvent,
  shouldHandle,
  summarizeTextForLog,
} from '../../bridge/src/events.js';
import { unwrapStateEntry } from '../../bridge/src/state-client.js';

const OWNER = 'ou_owner';
const OTHER = 'ou_other';

function messageEvent(overrides: Partial<BridgeEvent> = {}): BridgeEvent {
  return {
    eventId: 'evt_1',
    type: 'message',
    openId: OWNER,
    chatId: 'oc_chat',
    chatType: 'p2p',
    text: '补货建议',
    action: null,
    receivedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function cardEvent(overrides: Partial<BridgeEvent> = {}): BridgeEvent {
  return messageEvent({
    type: 'cardAction',
    chatType: null,
    text: null,
    action: { value: { key: 'card_1', choice: 'yes' }, tag: 'button' },
    ...overrides,
  });
}

describe('shouldHandle', () => {
  it('本人单聊消息要处理（G-02）', () => {
    expect(shouldHandle(messageEvent(), [OWNER])).toBe(true);
  });

  it('他人消息不处理', () => {
    expect(shouldHandle(messageEvent({ openId: OTHER }), [OWNER])).toBe(false);
  });

  it('群消息不处理，即使发送者是本人', () => {
    expect(shouldHandle(messageEvent({ chatType: 'group' }), [OWNER])).toBe(false);
  });

  it('本人卡片点击要处理，他人的不处理', () => {
    expect(shouldHandle(cardEvent(), [OWNER])).toBe(true);
    expect(shouldHandle(cardEvent({ openId: OTHER }), [OWNER])).toBe(false);
  });

  it('名单为空时一律不处理（失败安全）', () => {
    expect(shouldHandle(messageEvent(), [])).toBe(false);
    expect(shouldHandle(cardEvent(), [])).toBe(false);
  });

  it('没有 sender open_id 时不处理', () => {
    expect(shouldHandle(messageEvent({ openId: '' }), [OWNER])).toBe(false);
  });
});

describe('buildForwardPayload', () => {
  it('消息事件保留原文，不带 action 字段', () => {
    const payload = buildForwardPayload(messageEvent(), 'A');
    expect(payload).toEqual({
      eventId: 'evt_1',
      type: 'message',
      appRole: 'A',
      openId: OWNER,
      chatId: 'oc_chat',
      text: '补货建议',
      receivedAt: '2026-12-10T00:00:00.000Z',
    });
    expect('action' in payload).toBe(false);
    expect(bridgePayloadSchema.safeParse(payload).success).toBe(true);
  });

  it('卡片事件带 action，不带 text 字段', () => {
    const payload = buildForwardPayload(cardEvent(), 'B');
    expect(payload.type).toBe('cardAction');
    expect(payload.appRole).toBe('B');
    expect(payload.action).toEqual({ value: { key: 'card_1', choice: 'yes' }, tag: 'button' });
    expect('text' in payload).toBe(false);
    expect(confirmationCardPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it.each([
    null,
    {},
    { key: 'c1' },
    { choice: 'no' },
    { key: ' \t', choice: 'yes' },
    {
      key: 'c1',
      choice: 'approve',
    },
  ])('M-07 不接受缺失或未知选择：%j', (value) => {
    expect(() => buildForwardPayload(cardEvent({ action: { value } }), 'A')).toThrow();
  });

  it('Schema 要求必填字段 eventId/type/appRole/openId/receivedAt', () => {
    const base = buildForwardPayload(messageEvent(), 'C');
    for (const field of ['eventId', 'type', 'appRole', 'openId', 'receivedAt'] as const) {
      const partial: Record<string, unknown> = { ...base };
      delete partial[field];
      expect(bridgePayloadSchema.safeParse(partial).success).toBe(false);
    }
  });
});

describe('normalizeEvent', () => {
  it('从飞书原始回调里取消息原文与单聊类型', () => {
    const raw = {
      schema: '2.0',
      header: { event_id: 'evt_raw', event_type: 'im.message.receive_v1' },
      event: {
        sender: { sender_id: { open_id: OWNER } },
        message: {
          chat_id: 'oc_raw',
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: '本周补货' }),
        },
      },
    };
    const event = normalizeEvent(raw, new Date('2026-12-10T01:02:03.000Z'));
    expect(event).toMatchObject({
      eventId: 'evt_raw',
      type: 'message',
      openId: OWNER,
      chatId: 'oc_raw',
      chatType: 'p2p',
      text: '本周补货',
      receivedAt: '2026-12-10T01:02:03.000Z',
    });
  });

  it('识别 SDK 传下来的扁平卡片点击事件', () => {
    const raw = {
      event_id: 'evt_card',
      operator: { open_id: OWNER },
      action: { value: { cardId: 'card_9' } },
      context: { open_chat_id: 'oc_card' },
    };
    const event = normalizeEvent(raw, new Date('2026-12-10T02:00:00.000Z'));
    expect(event).toMatchObject({
      eventId: 'evt_card',
      type: 'cardAction',
      openId: OWNER,
      chatId: 'oc_card',
      text: null,
    });
    expect(event?.action).toEqual({ value: { cardId: 'card_9' } });
  });

  it('没有 event_id 的事件判为无效（无法去重）', () => {
    expect(
      normalizeEvent({ event: { sender: { sender_id: { open_id: OWNER } } } }, new Date()),
    ).toBe(null);
    expect(normalizeEvent('not-json', new Date())).toBeNull();
  });
});

describe('去重', () => {
  it('去重键带 event: 前缀', () => {
    expect(dedupeKey('evt_1')).toBe('event:evt_1');
  });

  it('状态里没有该事件就转发', () => {
    expect(decideDedupe(undefined)).toBe('forward');
    expect(decideDedupe(null)).toBe('forward');
  });

  it('状态里已有该事件就跳过', () => {
    expect(decideDedupe({ value: { processedAt: '2026-12-10T00:00:00.000Z' } })).toBe('skip');
    expect(decideDedupe('processed')).toBe('skip');
  });

  it('状态接口的几种外壳都能拆出值', () => {
    expect(unwrapStateEntry({ value: null })).toBeNull();
    expect(unwrapStateEntry({ entry: { value: 'processed' } })).toBe('processed');
    expect(unwrapStateEntry({ data: { value: 7 } })).toBe(7);
    expect(unwrapStateEntry('plain')).toBe('plain');
  });
});

describe('backoffDelay', () => {
  it('从 1 秒起翻倍且单调不减', () => {
    expect(backoffDelay(1)).toBe(1000);
    const delays = [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => backoffDelay(attempt));
    for (let index = 1; index < delays.length; index += 1) {
      const current = delays[index] ?? 0;
      const previous = delays[index - 1] ?? 0;
      expect(current).toBeGreaterThanOrEqual(previous);
    }
  });

  it('上限 60 秒', () => {
    expect(backoffDelay(10)).toBe(MAX_BACKOFF_MS);
    expect(backoffDelay(1000)).toBe(60_000);
    expect(backoffDelay(0)).toBe(1000);
  });
});

describe('summarizeTextForLog', () => {
  it('只给长度和摘要，不含原文', () => {
    const summary = summarizeTextForLog('本周补货建议');
    expect(summary.length).toBe(6);
    expect(summary.digest).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(summary)).not.toContain('本周补货');
    expect(summarizeTextForLog('别的文本').digest).not.toBe(summary.digest);
  });
});
