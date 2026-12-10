import type { Logger } from '../../compute/src/core/logger.js';
import { type PostJsonOptions, postJson } from './http.js';
import { describeError } from './json.js';

export type AlertSender = (message: string, fields?: Record<string, unknown>) => Promise<void>;

function buildOptions(options: {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
}): PostJsonOptions {
  return {
    timeoutMs: options.timeoutMs ?? 5000,
    ...(options.headers === undefined ? {} : { headers: options.headers }),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  };
}

/** 通用告警口子（ALERT_WEBHOOK_URL，F9）。 */
export function createWebhookAlertSender(options: {
  url: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  logger: Logger;
}): AlertSender {
  const requestOptions = buildOptions({
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });
  return async (message, fields) => {
    if (options.url.length === 0) {
      options.logger.warn({ event: 'alert.skipped', reason: 'no_alert_webhook_url', message });
      return;
    }
    try {
      const result = await postJson(options.url, { text: message, ...fields }, requestOptions);
      if (!result.ok) {
        options.logger.error({
          event: 'alert.webhook_failed',
          status: result.status,
          message,
        });
      }
    } catch (error) {
      options.logger.error({
        event: 'alert.webhook_error',
        error: describeError(error),
        message,
      });
    }
  };
}

/**
 * 计算模块 /alert：接口不存在（404/501）时只记日志，不当作故障。
 */
export function createComputeAlertSender(options: {
  baseUrl: string;
  authToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  logger: Logger;
}): AlertSender {
  const headers: Record<string, string> = {};
  if (options.authToken !== undefined && options.authToken.length > 0) {
    headers['authorization'] = `Bearer ${options.authToken}`;
  }
  const requestOptions = buildOptions({
    headers,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });
  return async (message, fields) => {
    try {
      const result = await postJson(
        `${options.baseUrl}/alert`,
        { message, ...fields },
        requestOptions,
      );
      if (result.status === 404 || result.status === 501) {
        options.logger.warn({
          event: 'alert.compute_endpoint_missing',
          status: result.status,
          message,
        });
        return;
      }
      if (!result.ok) {
        options.logger.error({
          event: 'alert.compute_failed',
          status: result.status,
          message,
        });
      }
    } catch (error) {
      options.logger.error({
        event: 'alert.compute_error',
        error: describeError(error),
        message,
      });
    }
  };
}
