import { describe, expect, it } from 'vitest';
import {
  AppError,
  isAppError,
  isRetryable,
  toAppError,
  withRetry,
} from '../../compute/src/core/errors.js';

describe('AppError', () => {
  it('默认不可重试，可显式标记', () => {
    const error = new AppError('upstream_failed', 'boom', { retryable: true, details: { a: 1 } });
    expect(error.code).toBe('upstream_failed');
    expect(error.retryable).toBe(true);
    expect(error.details).toEqual({ a: 1 });
    expect(isAppError(error)).toBe(true);
    expect(isRetryable(error)).toBe(true);
    expect(isRetryable(new Error('plain'))).toBe(false);
  });

  it('把未知错误包装成 internal 错误', () => {
    const wrapped = toAppError(new Error('inner'));
    expect(wrapped.code).toBe('internal');
    expect(wrapped.message).toBe('inner');
    expect(toAppError(wrapped)).toBe(wrapped);
    expect(toAppError('text').message).toContain('unexpected non-error');
  });
});

describe('withRetry', () => {
  it('可重试错误按次数重试后成功', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const value = await withRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new AppError('upstream_failed', 'temporary', { retryable: true });
        }
        return 'ok';
      },
      {
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );
    expect(value).toBe('ok');
    expect(attempts).toBe(3);
    expect(delays).toEqual([500, 1000]);
  });

  it('不可重试错误立即失败', async () => {
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts += 1;
          throw new AppError('bad_request', 'nope');
        },
        { sleep: async () => undefined },
      ),
    ).rejects.toThrow('nope');
    expect(attempts).toBe(1);
  });

  it('用完重试次数后抛出最后一次错误', async () => {
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts += 1;
          throw new AppError('upstream_failed', `fail-${attempts}`, { retryable: true });
        },
        { attempts: 2, sleep: async () => undefined },
      ),
    ).rejects.toThrow('fail-2');
    expect(attempts).toBe(2);
  });
});
