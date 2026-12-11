/** M-11 知识库与文档：目录、全文、新建文档（F8-01、F8-02、EP-F8-01）。 */
import { AppError, withRetry } from '../errors.js';

export interface WikiNode {
  /** 节点 token，文档链接用。 */
  nodeToken: string;
  /** 文档 token（obj_token），读全文用。 */
  token: string;
  title: string;
  /** 飞书节点类型，目前只用 docx（F8-02 走 docx 全文接口）。 */
  objType: string;
  parentToken: string;
  hasChild: boolean;
  url: string;
}

export type DocBlock =
  | { type: 'text'; text: string }
  | { type: 'heading1'; text: string }
  | { type: 'heading2'; text: string }
  | { type: 'heading3'; text: string };

export interface CreatedDocument {
  token: string;
  url: string;
}

/** 父级在 app.ts 里注入的依赖；实现可替换成 fake（EP-F8-01）。 */
export interface DocsClient {
  /** F8-03：先看目录；同一实例内一次运行只读一次（EP-F8-02）。 */
  listWikiNodes(spaceId?: string): Promise<WikiNode[]>;
  /** F8-02：按 token 现读全文，改了文档立刻生效。 */
  getDocRawContent(token: string): Promise<string>;
  /** 周报等场景新建文档，blocks 为纯文本/标题段落。 */
  createDocument(title: string, blocks: DocBlock[]): Promise<CreatedDocument>;
  /** 清目录缓存，供每日凌晨刷新或测试使用（EP-F8-02）。 */
  invalidateCatalog(): void;
}

export interface DocsClientOptions {
  /** 默认知识库 spaceId；请求里没带时用它。 */
  spaceId?: string;
  /** 令牌提供方，不写死 token（EP-F8-01）。 */
  token: () => Promise<string>;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  /** 文档站点域名，用来拼出处链接，例如 https://xxx.feishu.cn。 */
  docBaseUrl?: string;
  timeoutMs?: number;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  pageSize?: number;
}

interface RawNode {
  node_token?: string;
  obj_token?: string;
  obj_type?: string;
  title?: string;
  parent_node_token?: string;
  has_child?: boolean;
}

interface WikiListResponse {
  code?: number;
  msg?: string;
  data?: {
    items?: RawNode[];
    has_more?: boolean;
    page_token?: string;
  };
}

interface RawContentResponse {
  code?: number;
  msg?: string;
  data?: { content?: string };
}

interface CreateDocumentResponse {
  code?: number;
  msg?: string;
  data?: { document?: { document_id?: string } };
}

const DEFAULT_BASE_URL = 'https://open.feishu.cn';
const DEFAULT_DOC_BASE_URL = 'https://feishu.cn';
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_ATTEMPTS = 3;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGES = 200;
const MAX_BLOCKS_PER_REQUEST = 50;

/** 飞书表示令牌无效/过期的业务码，映射成 unauthorized 而不是上游失败。 */
const AUTH_CODES = new Set([99991661, 99991663, 99991664, 99991668]);

function headersFor(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json; charset=utf-8',
  };
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || (error as { code?: unknown }).code === 'ABORT_ERR')
  );
}

function blockPayload(block: DocBlock): Record<string, unknown> {
  const elements = [{ text_run: { content: block.text } }];
  switch (block.type) {
    case 'text':
      return { block_type: 2, text: { elements } };
    case 'heading1':
      return { block_type: 3, heading1: { elements } };
    case 'heading2':
      return { block_type: 4, heading2: { elements } };
    case 'heading3':
      return { block_type: 5, heading3: { elements } };
  }
}

export class FeishuDocsClient implements DocsClient {
  private readonly spaceId: string;
  private readonly token: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly docBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly attempts: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly pageSize: number;
  private readonly catalog = new Map<string, Promise<WikiNode[]>>();

  constructor(options: DocsClientOptions) {
    this.spaceId = options.spaceId?.trim() ?? '';
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.docBaseUrl = (options.docBaseUrl ?? DEFAULT_DOC_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.attempts = options.attempts ?? DEFAULT_ATTEMPTS;
    this.sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  }

  async listWikiNodes(spaceId?: string): Promise<WikiNode[]> {
    const key = (spaceId ?? this.spaceId).trim();
    if (key === '') {
      throw new AppError('bad_request', '缺少知识库 spaceId（EP-F8-01）');
    }
    const cached = this.catalog.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const request = this.fetchWikiNodes(key).catch((error: unknown) => {
      this.catalog.delete(key);
      throw error;
    });
    this.catalog.set(key, request);
    return request;
  }

  invalidateCatalog(): void {
    this.catalog.clear();
  }

  async getDocRawContent(token: string): Promise<string> {
    if (token.trim() === '') {
      throw new AppError('bad_request', '文档 token 为空');
    }
    const body = await this.requestJson<RawContentResponse>(
      `${this.baseUrl}/open-apis/docx/v1/documents/${encodeURIComponent(token)}/raw_content`,
      { method: 'GET' },
    );
    const content = body.data?.content;
    return typeof content === 'string' ? content : '';
  }

  async createDocument(title: string, blocks: DocBlock[]): Promise<CreatedDocument> {
    if (title.trim() === '') {
      throw new AppError('bad_request', '文档标题为空');
    }
    const body = await this.requestJson<CreateDocumentResponse>(
      `${this.baseUrl}/open-apis/docx/v1/documents`,
      { method: 'POST', body: { title } },
    );
    const token = body.data?.document?.document_id ?? '';
    if (token === '') {
      throw new AppError('upstream_failed', '新建文档没有返回 document_id');
    }
    for (let offset = 0; offset < blocks.length; offset += MAX_BLOCKS_PER_REQUEST) {
      const chunk = blocks.slice(offset, offset + MAX_BLOCKS_PER_REQUEST);
      await this.requestJson<{ code?: number; msg?: string }>(
        `${this.baseUrl}/open-apis/docx/v1/documents/${encodeURIComponent(token)}/blocks/${encodeURIComponent(token)}/children`,
        {
          method: 'POST',
          body: { children: chunk.map(blockPayload), index: offset },
        },
      );
    }
    return { token, url: `${this.docBaseUrl}/docx/${token}` };
  }

  private async fetchWikiNodes(spaceId: string): Promise<WikiNode[]> {
    const nodes: WikiNode[] = [];
    let pageToken = '';
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = new URLSearchParams({ page_size: String(this.pageSize) });
      if (pageToken !== '') {
        params.set('page_token', pageToken);
      }
      const body = await this.requestJson<WikiListResponse>(
        `${this.baseUrl}/open-apis/wiki/v2/spaces/${encodeURIComponent(spaceId)}/nodes?${params.toString()}`,
        { method: 'GET' },
      );
      for (const item of body.data?.items ?? []) {
        const objType = item.obj_type ?? '';
        // 只列 docx：全文接口只支持 docx，其他节点（表格、文件等）不进入检索目录。
        if (objType !== '' && objType !== 'docx') {
          continue;
        }
        const nodeToken = item.node_token ?? '';
        const token = item.obj_token ?? '';
        if (nodeToken === '' || token === '') {
          continue;
        }
        nodes.push({
          nodeToken,
          token,
          title: item.title ?? '',
          objType,
          parentToken: item.parent_node_token ?? '',
          hasChild: item.has_child === true,
          url: `${this.docBaseUrl}/wiki/${nodeToken}`,
        });
      }
      const next = body.data?.page_token ?? '';
      pageToken = next;
      if (body.data?.has_more !== true || pageToken === '') {
        return nodes;
      }
    }
    throw new AppError('upstream_failed', `知识库目录超过 ${MAX_PAGES} 页，疑似接口异常`);
  }

  private async requestJson<T>(url: string, init: { method: string; body?: unknown }): Promise<T> {
    const response = await withRetry(
      async () => {
        const requestInit: RequestInit = {
          method: init.method,
          headers: headersFor(await this.token()),
        };
        if (init.body !== undefined) {
          requestInit.body = JSON.stringify(init.body);
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        let result: Response;
        try {
          result = await this.fetchImpl(url, { ...requestInit, signal: controller.signal });
        } catch (error) {
          if (isAbortError(error)) {
            throw new AppError('upstream_failed', `文档接口超时：${url}`, {
              retryable: true,
              cause: error,
            });
          }
          throw new AppError('upstream_failed', `文档接口请求失败：${url}`, {
            retryable: true,
            cause: error,
          });
        } finally {
          clearTimeout(timer);
        }
        if (result.status === 401 || result.status === 403) {
          throw new AppError('unauthorized', `文档接口鉴权失败：HTTP ${result.status}`, {
            details: { status: result.status },
          });
        }
        if (result.status === 404) {
          throw new AppError('not_found', `文档不存在：${url}`, {
            details: { status: result.status },
          });
        }
        if (result.status === 429 || result.status >= 500) {
          throw new AppError('upstream_failed', `文档接口失败：HTTP ${result.status}`, {
            retryable: true,
            details: { status: result.status },
          });
        }
        if (!result.ok) {
          throw new AppError('upstream_failed', `文档接口失败：HTTP ${result.status}`, {
            details: { status: result.status },
          });
        }
        return result;
      },
      { attempts: this.attempts, sleep: this.sleep },
    );

    const text = await response.text();
    let body: T & { code?: number; msg?: string };
    try {
      body = JSON.parse(text) as T & { code?: number; msg?: string };
    } catch (error) {
      throw new AppError('upstream_failed', `文档接口返回非 JSON：${url}`, {
        details: { status: response.status },
        cause: error,
      });
    }
    if (body.code !== undefined && body.code !== 0) {
      if (AUTH_CODES.has(body.code)) {
        throw new AppError('unauthorized', `文档接口令牌无效：${body.code} ${body.msg ?? ''}`, {
          details: { code: body.code },
        });
      }
      throw new AppError('upstream_failed', `文档接口返回错误：${body.code} ${body.msg ?? ''}`, {
        details: { code: body.code },
      });
    }
    return body;
  }
}
