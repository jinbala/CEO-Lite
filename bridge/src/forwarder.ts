import type { Logger } from '../../compute/src/core/logger.js';
import { type BridgePayload, backoffDelay } from './events.js';
import { HttpError, isRetryableStatus, postJson } from './http.js';
import { describeError } from './json.js';

/** 首次失败后最多再重试 3 次（共 4 次尝试）。 */
export const MAX_FORWARD_RETRIES = 3;

export interface ForwardOutcome {
  ok: boolean;
  attempts: number;
  status: number | null;
  error: string | null;
}

export interface ForwarderOptions {
  url: string;
  /** 共享口令，写进 x-bridge-token；为空则不带该头。 */
  token?: string;
  timeoutMs: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  logger?: Logger;
}

export type Forwarder = (payload: BridgePayload) => Promise<ForwardOutcome>;

const defaultSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });

export function createForwarder(options: ForwarderOptions): Forwarder {
  const maxRetries = options.maxRetries ?? MAX_FORWARD_RETRIES;
  const attemptsAllowed = maxRetries + 1;
  const sleep = options.sleep ?? defaultSleep;
  const headers: Record<string, string> = {};
  if (options.token !== undefined && options.token.length > 0) {
    headers['x-bridge-token'] = options.token;
  }
  const requestOptions = {
    headers,
    timeoutMs: options.timeoutMs,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  };

  return async (payload: BridgePayload): Promise<ForwardOutcome> => {
    let status: number | null = null;
    let error: string | null = null;
    for (let attempt = 1; attempt <= attemptsAllowed; attempt += 1) {
      try {
        const result = await postJson(options.url, payload, requestOptions);
        if (result.ok) {
          return { ok: true, attempts: attempt, status: result.status, error: null };
        }
        status = result.status;
        error = `HTTP ${result.status}`;
        if (!isRetryableStatus(result.status)) {
          return { ok: false, attempts: attempt, status, error };
        }
      } catch (caught) {
        status = caught instanceof HttpError ? caught.status : null;
        error = describeError(caught);
      }
      if (attempt < attemptsAllowed) {
        options.logger?.warn({
          event: 'bridge.forward_retry',
          eventId: payload.eventId,
          attempt,
          delayMs: backoffDelay(attempt),
          status,
          error,
        });
        await sleep(backoffDelay(attempt));
      }
    }
    return { ok: false, attempts: attemptsAllowed, status, error };
  };
}
