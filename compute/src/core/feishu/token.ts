/** M-02 令牌：各应用 tenant_access_token 缓存到过期前再换（E-19）。 */
import { AppError, withRetry } from '../errors.js';

export type AppKey = 'A' | 'B' | 'C' | 'S';

export interface TokenRequest {
  appId: string;
  appSecret: string;
}

export interface TokenCacheOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** 提前多久换令牌，默认 5 分钟。 */
  refreshMarginMs?: number;
  baseUrl?: string;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

const DEFAULT_BASE_URL = 'https://open.feishu.cn';

export class TokenCache {
  private readonly cache = new Map<AppKey, CachedToken>();
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly marginMs: number;
  private readonly baseUrl: string;
  private readonly pending = new Map<AppKey, Promise<string>>();

  constructor(options: TokenCacheOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.marginMs = options.refreshMarginMs ?? 5 * 60 * 1000;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  }

  async get(app: AppKey, credentials: TokenRequest): Promise<string> {
    const cached = this.cache.get(app);
    if (cached !== undefined && cached.expiresAt - this.marginMs > this.now()) {
      return cached.token;
    }
    const inflight = this.pending.get(app);
    if (inflight !== undefined) {
      return inflight;
    }
    const request = this.fetchToken(app, credentials).finally(() => this.pending.delete(app));
    this.pending.set(app, request);
    return request;
  }

  /** 只清缓存，测试和密钥轮换时用。 */
  invalidate(app?: AppKey): void {
    if (app === undefined) {
      this.cache.clear();
      return;
    }
    this.cache.delete(app);
  }

  private async fetchToken(app: AppKey, credentials: TokenRequest): Promise<string> {
    if (credentials.appId === '' || credentials.appSecret === '') {
      throw new AppError('unauthorized', `应用 ${app} 缺少 App ID 或 Secret`);
    }
    const response = await withRetry(
      async () => {
        const result = await this.fetchImpl(
          `${this.baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify({
              app_id: credentials.appId,
              app_secret: credentials.appSecret,
            }),
          },
        );
        if (result.status === 429 || result.status >= 500) {
          throw new AppError('upstream_failed', `获取令牌失败：HTTP ${result.status}`, {
            retryable: true,
          });
        }
        return result;
      },
      { attempts: 3 },
    );

    const body = (await response.json()) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    };
    if (body.code !== 0 || typeof body.tenant_access_token !== 'string') {
      throw new AppError('unauthorized', `获取令牌被拒绝：${body.code ?? '?'} ${body.msg ?? ''}`);
    }
    const ttlMs = (body.expire ?? 7200) * 1000;
    this.cache.set(app, {
      token: body.tenant_access_token,
      expiresAt: this.now() + ttlMs,
    });
    return body.tenant_access_token;
  }
}
