export interface PostJsonOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface PostJsonResult {
  status: number;
  ok: boolean;
  body: string;
}

export class HttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, options: { status: number; retryable: boolean; cause?: unknown }) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'HttpError';
    this.status = options.status;
    this.retryable = options.retryable;
  }
}

/** 超时、网络错误、429、5xx 值得重试；其它 4xx 不重试。 */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;
}

export async function postJson(
  url: string,
  payload: unknown,
  options: PostJsonOptions = {},
): Promise<PostJsonResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...options.headers },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = await response.text();
    return { status: response.status, ok: response.ok, body };
  } catch (error) {
    throw new HttpError(`请求失败：${url}`, { status: 0, retryable: true, cause: error });
  } finally {
    clearTimeout(timer);
  }
}
