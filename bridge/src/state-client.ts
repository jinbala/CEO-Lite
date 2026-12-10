import type { Logger } from '../../compute/src/core/logger.js';
import { HttpError, isRetryableStatus, postJson } from './http.js';
import { asRecord, describeError, parseJsonText } from './json.js';

/** 计算模块状态接口（X-11）：POST /state/get、POST /state/put。 */
export interface StateClient {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
}

export interface StateClientOptions {
  baseUrl: string;
  authToken?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

/** 兼容 {value} / {entry:{value}} / {data:{value}} 几种外壳，取最内层的值。 */
export function unwrapStateEntry(parsed: unknown): unknown {
  const record = asRecord(parsed);
  if (record === null) {
    return parsed;
  }
  const entry = asRecord(record['entry']);
  if (entry !== null) {
    return entry['value'];
  }
  if ('value' in record) {
    return record['value'];
  }
  const data = asRecord(record['data']);
  if (data !== null) {
    return unwrapStateEntry(data);
  }
  return parsed;
}

export function createStateClient(options: StateClientOptions): StateClient {
  const timeoutMs = options.timeoutMs ?? 2000;
  const headers: Record<string, string> = {};
  if (options.authToken !== undefined && options.authToken.length > 0) {
    headers['authorization'] = `Bearer ${options.authToken}`;
  }
  const requestOptions = {
    headers,
    timeoutMs,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  };

  return {
    async get(key: string): Promise<unknown> {
      const result = await postJson(`${options.baseUrl}/state/get`, { key }, requestOptions);
      if (result.status === 404) {
        return undefined;
      }
      if (!result.ok) {
        throw new HttpError(`state/get 返回 ${result.status}`, {
          status: result.status,
          retryable: isRetryableStatus(result.status),
        });
      }
      return unwrapStateEntry(parseJsonText(result.body));
    },

    async put(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
      const body = ttlSeconds === undefined ? { key, value } : { key, value, ttlSeconds };
      const result = await postJson(`${options.baseUrl}/state/put`, body, requestOptions);
      if (!result.ok) {
        throw new HttpError(`state/put 返回 ${result.status}`, {
          status: result.status,
          retryable: isRetryableStatus(result.status),
        });
      }
      options.logger?.debug({ event: 'bridge.state_put', key, ttlSeconds: ttlSeconds ?? null });
    },
  };
}

export function describeStateFailure(error: unknown): string {
  return describeError(error);
}
