import { describe, expect, it } from 'vitest';
import { AppError } from '../../compute/src/core/errors.js';
import { type DocsClientOptions, FeishuDocsClient } from '../../compute/src/core/feishu/docs.js';

interface Call {
  url: string;
  init: RequestInit;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function capture(
  handler: (url: string, init: RequestInit, call: number) => Response | Promise<Response>,
): { calls: Call[]; fetchImpl: typeof fetch } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit, calls.length);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function makeClient(
  fetchImpl: typeof fetch,
  options: Partial<DocsClientOptions> = {},
): FeishuDocsClient {
  return new FeishuDocsClient({
    token: async () => 't-123',
    fetchImpl,
    sleep: async () => undefined,
    ...options,
  });
}

function authorizationOf(init: RequestInit): string {
  return (init.headers as Record<string, string> | undefined)?.['authorization'] ?? '';
}

describe('listWikiNodes（M-11）', () => {
  it('请求形状正确：GET wiki/v2/spaces/{id}/nodes，带分页和令牌', async () => {
    const { calls, fetchImpl } = capture(() =>
      jsonResponse({
        code: 0,
        data: {
          items: [
            {
              node_token: 'wik-1',
              obj_token: 'doc-1',
              obj_type: 'docx',
              title: '退款政策',
              parent_node_token: '',
              has_child: false,
            },
          ],
          has_more: false,
        },
      }),
    );
    const nodes = await makeClient(fetchImpl, {
      spaceId: 'space-1',
      docBaseUrl: 'https://example.feishu.cn',
    }).listWikiNodes();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://open.feishu.cn/open-apis/wiki/v2/spaces/space-1/nodes?page_size=50',
    );
    expect(calls[0]?.init.method).toBe('GET');
    expect(authorizationOf(calls[0]?.init ?? {})).toBe('Bearer t-123');
    expect(nodes).toEqual([
      {
        nodeToken: 'wik-1',
        token: 'doc-1',
        title: '退款政策',
        objType: 'docx',
        parentToken: '',
        hasChild: false,
        url: 'https://example.feishu.cn/wiki/wik-1',
      },
    ]);
  });

  it('同一实例内目录只读一次，清缓存后才重新读（EP-F8-02）', async () => {
    const { calls, fetchImpl } = capture(() =>
      jsonResponse({ code: 0, data: { items: [], has_more: false } }),
    );
    const client = makeClient(fetchImpl, { spaceId: 'space-1' });
    await client.listWikiNodes();
    await client.listWikiNodes();
    expect(calls).toHaveLength(1);

    client.invalidateCatalog();
    await client.listWikiNodes();
    expect(calls).toHaveLength(2);
  });

  it('分页读全目录，只保留 docx 节点', async () => {
    const { calls, fetchImpl } = capture((url) => {
      if (!url.includes('page_token=')) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              { node_token: 'wik-1', obj_token: 'doc-1', obj_type: 'docx', title: '一' },
              { node_token: 'wik-2', obj_token: 'sheet-1', obj_type: 'sheet', title: '表格' },
            ],
            has_more: true,
            page_token: 'page-2',
          },
        });
      }
      return jsonResponse({
        code: 0,
        data: {
          items: [{ node_token: 'wik-3', obj_token: 'doc-3', obj_type: 'docx', title: '三' }],
          has_more: false,
        },
      });
    });
    const nodes = await makeClient(fetchImpl).listWikiNodes('space-9');

    expect(calls.map((call) => call.url)).toEqual([
      'https://open.feishu.cn/open-apis/wiki/v2/spaces/space-9/nodes?page_size=50',
      'https://open.feishu.cn/open-apis/wiki/v2/spaces/space-9/nodes?page_size=50&page_token=page-2',
    ]);
    expect(nodes.map((node) => node.token)).toEqual(['doc-1', 'doc-3']);
  });

  it('没有 spaceId 时拒绝请求', async () => {
    const { calls, fetchImpl } = capture(() => jsonResponse({ code: 0, data: {} }));
    await expect(makeClient(fetchImpl).listWikiNodes()).rejects.toMatchObject({
      code: 'bad_request',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('getDocRawContent（F8-02）', () => {
  it('请求 docx/v1/documents/{token}/raw_content 并返回全文', async () => {
    const { calls, fetchImpl } = capture(() =>
      jsonResponse({ code: 0, data: { content: '退款政策正文' } }),
    );
    const text = await makeClient(fetchImpl).getDocRawContent('doccnAbc123');

    expect(text).toBe('退款政策正文');
    expect(calls[0]?.url).toBe(
      'https://open.feishu.cn/open-apis/docx/v1/documents/doccnAbc123/raw_content',
    );
    expect(calls[0]?.init.method).toBe('GET');
    expect(authorizationOf(calls[0]?.init ?? {})).toBe('Bearer t-123');
  });

  it('401 映射为 unauthorized 且不重试', async () => {
    const { calls, fetchImpl } = capture(() => new Response('unauthorized', { status: 401 }));
    const error = await makeClient(fetchImpl)
      .getDocRawContent('doc-1')
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: 'unauthorized' });
    expect(calls).toHaveLength(1);
  });

  it('500 映射为可重试的 upstream_failed，重试后仍失败', async () => {
    const { calls, fetchImpl } = capture(() => new Response('boom', { status: 500 }));
    const error = await makeClient(fetchImpl, { attempts: 3 })
      .getDocRawContent('doc-1')
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: 'upstream_failed', retryable: true });
    expect(calls).toHaveLength(3);
  });

  it('令牌无效的业务码也映射为 unauthorized', async () => {
    const { fetchImpl } = capture(() =>
      jsonResponse({ code: 99991663, msg: 'invalid access token' }),
    );
    await expect(makeClient(fetchImpl).getDocRawContent('doc-1')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('空 token 不发请求', async () => {
    const { calls, fetchImpl } = capture(() => jsonResponse({ code: 0, data: {} }));
    await expect(makeClient(fetchImpl).getDocRawContent('  ')).rejects.toMatchObject({
      code: 'bad_request',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('createDocument', () => {
  it('先建文档再按块写入，请求形状符合 docx 接口', async () => {
    const { calls, fetchImpl } = capture((url) => {
      if (url.endsWith('/open-apis/docx/v1/documents')) {
        return jsonResponse({ code: 0, data: { document: { document_id: 'doc-9' } } });
      }
      return jsonResponse({ code: 0, data: {} });
    });
    const created = await makeClient(fetchImpl, {
      docBaseUrl: 'https://example.feishu.cn/',
    }).createDocument('周报 2026-12-07', [
      { type: 'heading1', text: '本周概览' },
      { type: 'text', text: '订单 30 单' },
    ]);

    expect(calls[0]?.url).toBe('https://open.feishu.cn/open-apis/docx/v1/documents');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ title: '周报 2026-12-07' });

    expect(calls[1]?.url).toBe(
      'https://open.feishu.cn/open-apis/docx/v1/documents/doc-9/blocks/doc-9/children',
    );
    expect(calls[1]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
      children: [
        {
          block_type: 3,
          heading1: { elements: [{ text_run: { content: '本周概览' } }] },
        },
        {
          block_type: 2,
          text: { elements: [{ text_run: { content: '订单 30 单' } }] },
        },
      ],
      index: 0,
    });
    expect(created).toEqual({ token: 'doc-9', url: 'https://example.feishu.cn/docx/doc-9' });
  });

  it('没有正文块时只建空文档', async () => {
    const { calls, fetchImpl } = capture(() =>
      jsonResponse({ code: 0, data: { document: { document_id: 'doc-9' } } }),
    );
    await makeClient(fetchImpl).createDocument('空文档', []);
    expect(calls).toHaveLength(1);
  });
});
