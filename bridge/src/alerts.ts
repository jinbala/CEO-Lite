import type { Logger } from '../../compute/src/core/logger.js';
import { type PostJsonOptions, postJson } from './http.js';
import { describeError } from './json.js';

/** 第一个参数是稳定告警代码（如 bridge.forward_failed），fields 提供标题/详情等上下文。 */
export type AlertSender = (code: string, fields?: Record<string, unknown>) => Promise<void>;

export interface ComputeAlertPayload {
  code: string;
  title: string;
  detail: string;
  recovered: boolean;
}

const TITLES: Record<string, string> = {
  'bridge.connection_lost': '桥接长连接断线',
  'bridge.connection_recovered': '桥接长连接已恢复',
  'bridge.forward_failed': '桥接事件转发失败',
  'bridge.forward_crashed': '桥接事件转发异常',
  'bridge.state_unavailable': '计算模块状态接口不可用',
};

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

/** 把旧的 (message, fields) 调用转换成 compute /alert 的四字段契约。 */
export function buildAlertPayload(
  code: string,
  fields: Record<string, unknown> = {},
): ComputeAlertPayload {
  const explicitTitle = fields['title'];
  const explicitDetail = fields['detail'];
  const rest: Record<string, unknown> = { ...fields };
  delete rest['title'];
  delete rest['detail'];
  delete rest['recovered'];
  let detail = code;
  if (typeof explicitDetail === 'string' && explicitDetail.length > 0) {
    detail = explicitDetail;
  } else if (Object.keys(rest).length > 0) {
    try {
      detail = JSON.stringify(rest);
    } catch {
      detail = code;
    }
  }
  return {
    code,
    title:
      typeof explicitTitle === 'string' && explicitTitle.length > 0
        ? explicitTitle
        : (TITLES[code] ?? code),
    detail,
    recovered: fields['recovered'] === true || /(?:^|[._-])recover(?:ed)?$/i.test(code),
  };
}

/** 告警统一走 compute /alert（S 应用发用户单聊），bridge 不再直接发群。 */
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
  return async (code, fields) => {
    const payload = buildAlertPayload(code, fields);
    try {
      const result = await postJson(`${options.baseUrl}/alert`, payload, requestOptions);
      if (result.status === 404 || result.status === 501) {
        options.logger.warn({
          event: 'alert.compute_endpoint_missing',
          status: result.status,
          code,
        });
        return;
      }
      if (!result.ok) {
        options.logger.error({
          event: 'alert.compute_failed',
          status: result.status,
          code,
        });
        return;
      }
      let body: unknown;
      try {
        body = JSON.parse(result.body);
      } catch {
        options.logger.warn({ event: 'alert.compute_bad_response', status: result.status, code });
        return;
      }
      const record =
        typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
      if (record['duplicate'] === true) {
        options.logger.info({ event: 'alert.duplicate', code });
      } else if (record['sent'] === false) {
        options.logger.warn({ event: 'alert.not_sent', code });
      }
    } catch (error) {
      options.logger.error({
        event: 'alert.compute_error',
        error: describeError(error),
        code,
      });
    }
  };
}

/**
 * @deprecated 告警统一走 compute /alert；保留此入口兼容旧调用，不再直接 POST 告警群 Webhook。
 * 兼容旧调用方只传 ALERT_WEBHOOK_URL 的情况：优先显式 baseUrl，其次 COMPUTE_BASE_URL，
 * 最后回退到同机默认端口 127.0.0.1:8790。
 */
export function createWebhookAlertSender(options: {
  url?: string;
  baseUrl?: string;
  authToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  logger: Logger;
}): AlertSender {
  const baseUrl =
    options.baseUrl?.trim() ||
    process.env['COMPUTE_BASE_URL']?.trim() ||
    `http://${process.env['COMPUTE_HOST']?.trim() || '127.0.0.1'}:${
      process.env['COMPUTE_PORT']?.trim() || '8790'
    }`;
  if (options.url !== undefined && options.url.length > 0) {
    options.logger.warn({ event: 'alert.webhook_ignored', reason: 'route_through_compute' });
  }
  return createComputeAlertSender({
    baseUrl,
    authToken: options.authToken ?? process.env['COMPUTE_AUTH_TOKEN'] ?? '',
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    logger: options.logger,
  });
}
