/** 确认状态机（F6-13、F6-13a、F6-15）：纯逻辑，供 /confirm/transition 与过期扫描共用。 */

export const CONFIRM_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export type ConfirmStatus = (typeof CONFIRM_STATUSES)[number];
export type ConfirmNext = Exclude<ConfirmStatus, 'pending'>;

/** 点击或过期后状态保留 1 天，便于审计（值本身另有 TTL，见 X-11）。 */
export const CONFIRM_RESOLVED_TTL_SECONDS = 86400;

/** 卡片发出 2 小时无响应提醒一次（F6-15）。 */
export const REMIND_AFTER_MS = 2 * 60 * 60 * 1000;

const ALLOWED_NEXT: readonly string[] = ['approved', 'rejected', 'expired'];

/** 确认状态值：允许调用方附带动作内容等字段（F6-13a）。 */
export type ConfirmValue = Record<string, unknown> & {
  status?: unknown;
  createdAt?: unknown;
  expiresAt?: unknown;
  remindedAt?: unknown;
  messageId?: unknown;
};

export type TransitionReason = 'missing' | 'not_pending' | 'expired' | 'invalid_next';

export interface TransitionInput {
  /** 卡片编号（不带 confirm. 前缀）。 */
  key: string;
  /** /state/get 读到的原值；不存在时传 null。 */
  value: ConfirmValue | null | undefined;
  next: ConfirmNext;
  /** 只允许从 pending 迁移；不传时不校验。 */
  expected?: ConfirmStatus;
  now?: number;
  /** 迁移后保留秒数，默认 1 天。 */
  ttlSeconds?: number;
}

export interface TransitionResult {
  key: string;
  transitioned: boolean;
  status: string;
  value?: ConfirmValue;
  ttlSeconds?: number;
  reason?: TransitionReason;
}

export function statusOf(value: ConfirmValue | null | undefined): string {
  if (value === null || value === undefined) {
    return 'missing';
  }
  return typeof value.status === 'string' && value.status !== '' ? value.status : 'missing';
}

/** 解析 ISO 时间；空值或非法值返回 null。 */
export function parseConfirmTime(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return null;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 是否已到过期时间（不看状态）。没有 expiresAt 时视为未过期。 */
export function isPastExpiry(value: ConfirmValue | null | undefined, now = Date.now()): boolean {
  const expiresAt = parseConfirmTime(value?.expiresAt);
  return expiresAt !== null && expiresAt <= now;
}

/** 过期扫描用：pending 且 expiresAt <= now（F6-15、AC-F6-4）。 */
export function shouldExpire(value: ConfirmValue | null | undefined, now = Date.now()): boolean {
  return statusOf(value) === 'pending' && isPastExpiry(value, now);
}

/** 2 小时未响应且未提醒过（F6-15）；已过期的不再提醒。 */
export function shouldRemind(value: ConfirmValue | null | undefined, now = Date.now()): boolean {
  if (statusOf(value) !== 'pending' || isPastExpiry(value, now)) {
    return false;
  }
  if (value?.remindedAt !== undefined && value?.remindedAt !== null && value?.remindedAt !== '') {
    return false;
  }
  const createdAt = parseConfirmTime(value?.createdAt) ?? parseConfirmTime(value?.['at']);
  return createdAt !== null && createdAt + REMIND_AFTER_MS <= now;
}

/**
 * 把 pending 迁到 approved / rejected / expired；其余情况拒绝。
 * - 非 pending（含不存在）一律拒绝，保证同一张卡片只生效一次（F6-13、F6-13a）。
 * - 已过期不能确认或驳回；标记为 expired 始终允许（由扫描或点击时的判断驱动）。
 */
export function transitionConfirm(input: TransitionInput): TransitionResult {
  const now = input.now ?? Date.now();
  const current = statusOf(input.value);
  const ttlSeconds = input.ttlSeconds ?? CONFIRM_RESOLVED_TTL_SECONDS;

  if (!ALLOWED_NEXT.includes(input.next)) {
    return { key: input.key, transitioned: false, status: current, reason: 'invalid_next' };
  }
  if (input.value === null || input.value === undefined || current === 'missing') {
    return { key: input.key, transitioned: false, status: 'missing', reason: 'missing' };
  }
  if (input.expected !== undefined && current !== input.expected) {
    return { key: input.key, transitioned: false, status: current, reason: 'not_pending' };
  }
  if (current !== 'pending') {
    return { key: input.key, transitioned: false, status: current, reason: 'not_pending' };
  }
  if (input.next !== 'expired' && isPastExpiry(input.value, now)) {
    return { key: input.key, transitioned: false, status: 'expired', reason: 'expired' };
  }

  const value: ConfirmValue = {
    ...input.value,
    status: input.next,
    resolvedAt: new Date(now).toISOString(),
  };
  return { key: input.key, transitioned: true, status: input.next, value, ttlSeconds };
}
