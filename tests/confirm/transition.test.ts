import { describe, expect, it } from 'vitest';
import {
  CONFIRM_RESOLVED_TTL_SECONDS,
  REMIND_AFTER_MS,
  shouldExpire,
  shouldRemind,
  statusOf,
  transitionConfirm,
  type ConfirmValue,
} from '../../compute/src/modules/confirm/transition.js';

const NOW = Date.parse('2026-12-11T08:00:00.000Z');
const CREATED_AT = '2026-12-10T08:00:00.000Z';

function pending(overrides: Partial<ConfirmValue> = {}): ConfirmValue {
  return {
    status: 'pending',
    createdAt: CREATED_AT,
    expiresAt: '2026-12-11T08:00:00.000Z',
    messageId: 'om_test',
    action: { title: '补货清单', detail: '' },
    ...overrides,
  };
}

describe('transitionConfirm', () => {
  it('pending 可以确认，并带上迁移后的值', () => {
    const result = transitionConfirm({
      key: 'c-1',
      value: pending(),
      next: 'approved',
      now: NOW - 1,
    });
    expect(result.transitioned).toBe(true);
    expect(result.status).toBe('approved');
    expect(result.value).toMatchObject({ status: 'approved', messageId: 'om_test' });
    expect(result.value?.['resolvedAt']).toBe(new Date(NOW - 1).toISOString());
    expect(result.ttlSeconds).toBe(CONFIRM_RESOLVED_TTL_SECONDS);
  });

  it('pending 可以驳回', () => {
    const result = transitionConfirm({
      key: 'c-1',
      value: pending(),
      next: 'rejected',
      now: NOW - 1,
    });
    expect(result.transitioned).toBe(true);
    expect(result.status).toBe('rejected');
  });

  it('pending 可以标记过期（扫描用）', () => {
    const result = transitionConfirm({
      key: 'c-1',
      value: pending(),
      next: 'expired',
      now: NOW + 1,
    });
    expect(result.transitioned).toBe(true);
    expect(result.status).toBe('expired');
  });

  it('已过期不能再确认或驳回', () => {
    for (const next of ['approved', 'rejected'] as const) {
      const result = transitionConfirm({ key: 'c-1', value: pending(), next, now: NOW + 1 });
      expect(result.transitioned).toBe(false);
      expect(result.status).toBe('expired');
      expect(result.reason).toBe('expired');
      expect(result.value).toBeUndefined();
    }
  });

  it('非 pending 一律拒绝（重复点击只生效一次）', () => {
    for (const status of ['approved', 'rejected', 'expired'] as const) {
      const result = transitionConfirm({
        key: 'c-1',
        value: pending({ status }),
        next: status === 'rejected' ? 'approved' : 'rejected',
        now: NOW - 1,
      });
      expect(result.transitioned).toBe(false);
      expect(result.status).toBe(status);
      expect(result.reason).toBe('not_pending');
    }
  });

  it('状态不存在时拒绝', () => {
    for (const value of [null, undefined, {}]) {
      const result = transitionConfirm({
        key: 'c-1',
        value: value as ConfirmValue | null | undefined,
        next: 'approved',
        now: NOW,
      });
      expect(result.transitioned).toBe(false);
      expect(result.status).toBe('missing');
      expect(result.reason).toBe('missing');
      expect(result.value).toBeUndefined();
    }
  });

  it('expected 与实际状态不一致时拒绝', () => {
    const result = transitionConfirm({
      key: 'c-1',
      value: pending({ status: 'approved' }),
      next: 'approved',
      expected: 'pending',
      now: NOW - 1,
    });
    expect(result.transitioned).toBe(false);
    expect(result.status).toBe('approved');
    expect(result.reason).toBe('not_pending');
  });

  it('过期时间缺失或非法时按未过期处理', () => {
    for (const expiresAt of [undefined, '', 'not-a-date']) {
      const result = transitionConfirm({
        key: 'c-1',
        value: pending({ expiresAt }),
        next: 'approved',
        now: NOW + 10 * REMIND_AFTER_MS,
      });
      expect(result.transitioned).toBe(true);
      expect(result.status).toBe('approved');
    }
  });

  it('保留原值里的其它字段，且可指定保留时长', () => {
    const value = pending({ action: { title: '测试动作' }, receiveId: 'ou_1' });
    const result = transitionConfirm({
      key: 'c-1',
      value,
      next: 'approved',
      now: NOW - 1,
      ttlSeconds: 60,
    });
    expect(result.ttlSeconds).toBe(60);
    expect(result.value).toMatchObject({ action: { title: '测试动作' }, receiveId: 'ou_1' });
  });
});

describe('statusOf / shouldExpire / shouldRemind', () => {
  it('statusOf 把缺失状态归为 missing', () => {
    expect(statusOf(null)).toBe('missing');
    expect(statusOf({})).toBe('missing');
    expect(statusOf({ status: '' })).toBe('missing');
    expect(statusOf({ status: 'pending' })).toBe('pending');
  });

  it('shouldExpire 只看 pending 且已到 expiresAt', () => {
    expect(shouldExpire(pending(), NOW - 1)).toBe(false);
    expect(shouldExpire(pending(), NOW)).toBe(true);
    expect(shouldExpire(pending({ status: 'approved' }), NOW + 1)).toBe(false);
    expect(shouldExpire(pending({ expiresAt: undefined }), NOW + 1)).toBe(false);
  });

  it('2 小时未响应提醒一次，写过 remindedAt 后不再提醒', () => {
    expect(shouldRemind(pending(), NOW)).toBe(false);
    const later = Date.parse(CREATED_AT) + REMIND_AFTER_MS;
    expect(shouldRemind(pending(), later)).toBe(true);
    expect(shouldRemind(pending({ remindedAt: new Date(later).toISOString() }), later)).toBe(false);
    expect(shouldRemind(pending({ status: 'rejected' }), later)).toBe(false);
    expect(shouldRemind(pending(), Date.parse('2026-12-11T08:00:00.000Z') + 1)).toBe(false);
  });

  it('老数据没有 createdAt 时回退到 at', () => {
    const later = Date.parse(CREATED_AT) + REMIND_AFTER_MS;
    expect(shouldRemind({ status: 'pending', at: CREATED_AT }, later)).toBe(true);
  });
});
