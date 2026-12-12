import { createHash } from 'node:crypto';
import { z } from 'zod';
import { asRecord, type JsonRecord, parseJsonText, pickString } from './json.js';

export type AppRole = 'A' | 'B' | 'C';
export type BridgeEventType = 'message' | 'cardAction';

/** 已处理事件编号保留 7 天（F6-05）。 */
export const DEDUPE_TTL_SECONDS = 7 * 24 * 60 * 60;
/** 断线重连退避上限：60 秒（F6-07）。 */
export const MAX_BACKOFF_MS = 60_000;

/** 事件规范化后的内部表示：与飞书原始 JSON 解耦。 */
export interface BridgeEvent {
  eventId: string;
  type: BridgeEventType;
  openId: string;
  chatId: string;
  chatType: string | null;
  text: string | null;
  action: JsonRecord | null;
  receivedAt: string;
}

/** 转发给 n8n 的载荷（EP-F6-03，见 docs/contracts/bridge-event.schema.json）。 */
export const bridgePayloadSchema = z
  .object({
    eventId: z.string().min(1),
    type: z.enum(['message', 'cardAction']),
    appRole: z.enum(['A', 'B', 'C']),
    openId: z.string().min(1),
    chatId: z.string(),
    text: z.string().optional(),
    action: z.record(z.string(), z.unknown()).optional(),
    receivedAt: z.string().min(1),
  })
  .strict();

export type BridgePayload = z.infer<typeof bridgePayloadSchema>;

/** M-07 的按钮载荷；保留飞书 action 的其他字段以及 n8n 已消费的原始形状。 */
export const confirmationActionSchema = z.looseObject({
  value: z.looseObject({ key: z.string().regex(/\S/u), choice: z.enum(['yes', 'no']) }),
});

export const confirmationCardPayloadSchema = bridgePayloadSchema.extend({
  type: z.literal('cardAction'),
  action: confirmationActionSchema,
});

function extractMessageText(message: JsonRecord | null): string | null {
  if (message === null) {
    return null;
  }
  const messageType = message['message_type'];
  if (typeof messageType === 'string' && messageType !== 'text') {
    return null;
  }
  const content = message['content'];
  if (typeof content === 'string') {
    const parsed = asRecord(parseJsonText(content));
    const text = parsed?.['text'];
    return typeof text === 'string' ? text : null;
  }
  const parsed = asRecord(content);
  const text = parsed?.['text'];
  return typeof text === 'string' ? text : null;
}

/**
 * 把飞书回调还原成 BridgeEvent（F6-03、EP-F6-02）。
 * 同时接受两种形态：原始回调（event/header 包裹）和 SDK 传下来的扁平事件体。
 * 没有 event_id 的事件无法去重，直接判为无效（F6-05）。
 */
export function normalizeEvent(raw: unknown, receivedAt: Date): BridgeEvent | null {
  const root = asRecord(raw);
  if (root === null) {
    return null;
  }
  const body = asRecord(root['event']) ?? root;
  const header = asRecord(root['header']);
  const eventId =
    pickString(root, 'event_id') ?? pickString(header, 'event_id') ?? pickString(body, 'event_id');
  if (eventId === undefined) {
    return null;
  }
  const eventType =
    pickString(header, 'event_type') ??
    pickString(root, 'event_type') ??
    pickString(body, 'event_type');
  const isCardAction =
    eventType === 'card.action.trigger' ||
    asRecord(body['action']) !== null ||
    asRecord(body['operator']) !== null;
  const type: BridgeEventType = isCardAction ? 'cardAction' : 'message';
  const openId = isCardAction
    ? (pickString(body, 'operator', 'open_id') ?? '')
    : (pickString(body, 'sender', 'sender_id', 'open_id') ?? '');
  const chatId = isCardAction
    ? (pickString(body, 'context', 'open_chat_id') ?? pickString(body, 'open_chat_id') ?? '')
    : (pickString(body, 'message', 'chat_id') ?? '');
  const chatType = isCardAction
    ? (pickString(body, 'context', 'chat_type') ?? null)
    : (pickString(body, 'message', 'chat_type') ?? null);
  return {
    eventId,
    type,
    openId,
    chatId,
    chatType,
    text: isCardAction ? null : extractMessageText(asRecord(body['message'])),
    action: isCardAction ? asRecord(body['action']) : null,
    receivedAt: receivedAt.toISOString(),
  };
}

/**
 * 过滤规则（G-02、EP-F6-02）：只处理用户本人；消息只处理单聊，卡片点击放行。
 * 名单为空时一律不处理（失败安全，避免把他人消息转给 n8n）。
 */
export function shouldHandle(event: BridgeEvent, ownerOpenIds: readonly string[]): boolean {
  if (ownerOpenIds.length === 0) {
    return false;
  }
  if (event.openId.length === 0) {
    return false;
  }
  if (!ownerOpenIds.includes(event.openId)) {
    return false;
  }
  if (event.type === 'cardAction') {
    return true;
  }
  return event.chatType === 'p2p';
}

/** 统一两种事件的转发格式；文字只保留原文，不外发到别处（EP-F6-01）。 */
export function buildForwardPayload(event: BridgeEvent, appRole: AppRole): BridgePayload {
  const payload: BridgePayload = {
    eventId: event.eventId,
    type: event.type,
    appRole,
    openId: event.openId,
    chatId: event.chatId,
    receivedAt: event.receivedAt,
  };
  if (event.text !== null) {
    payload.text = event.text;
  }
  if (event.action !== null) {
    payload.action = event.action;
  }
  return (event.type === 'cardAction' ? confirmationCardPayloadSchema : bridgePayloadSchema).parse(
    payload,
  );
}

export function dedupeKey(eventId: string): string {
  return `event:${eventId}`;
}

export type DedupeDecision = 'forward' | 'skip';

/**
 * 状态里已有这条 event_id 就跳过；查不到才转发（F6-05）。
 * 状态接口的取值外壳由 state-client 的 unwrapStateEntry 拆掉，这里只看“有没有值”。
 */
export function decideDedupe(existing: unknown): DedupeDecision {
  if (existing === null || existing === undefined) {
    return 'forward';
  }
  return 'skip';
}

/** 断线重连指数退避，第 1 次 1 秒，翻倍，上限 60 秒（EP-F6-06）。 */
export function backoffDelay(attempt: number, baseMs = 1000): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;
  return Math.min(MAX_BACKOFF_MS, baseMs * 2 ** (safeAttempt - 1));
}

/** 日志只记长度与摘要，不记原文（E-24）。 */
export function summarizeTextForLog(text: string): { length: number; digest: string } {
  return {
    length: text.length,
    digest: createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12),
  };
}
