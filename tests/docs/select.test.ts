import { describe, expect, it } from 'vitest';
import { AppError } from '../../compute/src/core/errors.js';
import {
  buildCitations,
  type DocCatalogEntry,
  type DocContent,
  filterObsolete,
  formatDocContext,
  isObsoleteTitle,
  MAX_DOC_CHARS,
  selectDocs,
  summarizeDoc,
  truncateDocs,
} from '../../compute/src/modules/docs/select.js';

function entry(overrides: Partial<DocCatalogEntry> = {}): DocCatalogEntry {
  return {
    token: 'doc-1',
    title: '退款政策',
    summary: '退款申请的条件和步骤',
    url: 'https://example.feishu.cn/wiki/w1',
    obsolete: false,
    ...overrides,
  };
}

function content(token: string, body: string, title = token): DocContent {
  return { token, title, url: `https://example.feishu.cn/wiki/${token}`, content: body };
}

function paragraphsDoc(token: string, count: number, bodyLength = 140): DocContent {
  const lines = Array.from(
    { length: count },
    (_, index) => `第${index}段：${'资'.repeat(bodyLength)}`,
  );
  return content(token, lines.join('\n'));
}

describe('作废过滤（F8-07）', () => {
  it('标题带【作废】前缀的文档被识别并过滤', () => {
    expect(isObsoleteTitle('【作废】旧退款政策')).toBe(true);
    expect(isObsoleteTitle('  【作废】旧退款政策')).toBe(true);
    expect(isObsoleteTitle('退款政策')).toBe(false);

    const filtered = filterObsolete([
      entry({ token: 'a', title: '退款政策' }),
      entry({ token: 'b', title: '【作废】旧退款政策' }),
      entry({ token: 'c', title: '售后流程', obsolete: true }),
    ]);
    expect(filtered.map((doc) => doc.token)).toEqual(['a']);
  });

  it('选文档时不会选到作废文档（AC-F8-4）', () => {
    const selected = selectDocs(
      [
        entry({ token: 'old', title: '【作废】退款政策' }),
        entry({ token: 'new', title: '退款政策（2026 版）' }),
      ],
      '退款政策',
    );
    expect(selected.map((doc) => doc.token)).toEqual(['new']);
  });
});

describe('选文档（F8-03）', () => {
  it('最多选 3 份，默认按目录顺序稳定排列', () => {
    const catalog = ['退款一', '退款二', '退款三', '退款四', '退款五'].map((title, index) =>
      entry({ token: `doc-${index}`, title, summary: '' }),
    );
    const selected = selectDocs(catalog, '退款');
    expect(selected).toHaveLength(3);
    expect(selected.map((doc) => doc.token)).toEqual(['doc-0', 'doc-1', 'doc-2']);
  });

  it('maxDocs 可以调小，0 份就不选', () => {
    const catalog = [
      entry({ token: 'a', title: '退款政策' }),
      entry({ token: 'b', title: '退款流程' }),
    ];
    expect(selectDocs(catalog, '退款', 1).map((doc) => doc.token)).toEqual(['a']);
    expect(selectDocs(catalog, '退款', 0)).toEqual([]);
  });

  it('标题命中排在摘要命中的前面，无关文档不入选', () => {
    const selected = selectDocs(
      [
        entry({ token: 'summary', title: '售后流程', summary: '退款政策与退款步骤都在这里' }),
        entry({ token: 'title', title: '退款政策说明', summary: '' }),
        entry({ token: 'unrelated', title: '发票开具', summary: '开票抬头与税率' }),
      ],
      '退款政策',
    );
    expect(selected.map((doc) => doc.token)).toEqual(['title', 'summary']);
  });

  it('没有相关文档时返回空数组（AC-F8-2）', () => {
    const catalog = [
      entry({ token: 'a', title: '退款政策', summary: '退款条件' }),
      entry({ token: 'b', title: '发票开具', summary: '开票抬头' }),
    ];
    expect(selectDocs(catalog, '今天天气如何')).toEqual([]);
  });

  it('问题为空时按目录顺序取前几份', () => {
    const catalog = [entry({ token: 'a' }), entry({ token: 'b', title: '售后流程' })];
    expect(selectDocs(catalog, '').map((doc) => doc.token)).toEqual(['a', 'b']);
  });
});

describe('按段落截断（F8-05）', () => {
  it('默认上限 2 万字，总长度不超限且标记 truncated', () => {
    const docs = [paragraphsDoc('long-1', 100), paragraphsDoc('long-2', 100)];
    const totalBefore = docs.reduce((sum, doc) => sum + doc.content.length, 0);
    expect(totalBefore).toBeGreaterThan(MAX_DOC_CHARS);

    const result = truncateDocs(docs);
    expect(result.truncated).toBe(true);
    expect(result.documents).toHaveLength(2);
    const totalAfter = result.documents.reduce((sum, doc) => sum + doc.content.length, 0);
    expect(totalAfter).toBeLessThanOrEqual(MAX_DOC_CHARS);
  });

  it('截取保留完整段落和出处', () => {
    const result = truncateDocs([paragraphsDoc('long', 100, 100)], 3000);
    expect(result.truncated).toBe(true);
    const text = result.documents[0]?.content ?? '';
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(3000);
    for (const line of text.split('\n')) {
      expect(line).toMatch(/^第\d+段：资+$/);
    }
    expect(result.documents[0]?.url).toBe('https://example.feishu.cn/wiki/long');
    expect(buildCitations(result.documents)).toEqual([
      {
        index: 1,
        token: 'long',
        title: 'long',
        url: 'https://example.feishu.cn/wiki/long',
      },
    ]);
  });

  it('没超限时内容原样保留，不算截断', () => {
    const docs = [content('a', '第一段\n第二段')];
    expect(truncateDocs(docs, 100)).toEqual({ documents: docs, truncated: false });
  });

  it('短文档用不完的额度让给长文档，不浪费预算', () => {
    const docs = [paragraphsDoc('long', 200, 100), content('short', '短文档一段')];
    const result = truncateDocs(docs, 5000);
    const first = result.documents[0]?.content.length ?? 0;
    const second = result.documents[1]?.content.length ?? 0;
    expect(first + second).toBeLessThanOrEqual(5000);
    expect(first).toBeGreaterThan(4000);
    expect(second).toBe('短文档一段'.length);
  });

  it('上限不是有限数字时报参数错误', () => {
    expect(() => truncateDocs([content('a', 'x')], Number.NaN)).toThrow(AppError);
  });
});

describe('摘要、出处和提示词拼接', () => {
  it('摘要取第一段正文，去掉标题符号并按长度截断', () => {
    expect(summarizeDoc('\n# 退款政策\n详细说明')).toBe('退款政策');
    expect(summarizeDoc('这是一句摘要\n正文')).toBe('这是一句摘要');
    const long = summarizeDoc('长'.repeat(100), 10);
    expect(long).toBe(`${'长'.repeat(10)}…`);
    expect(summarizeDoc('   \n\n')).toBe('');
  });

  it('出处按 1 开始编号，和提示词里的编号一致', () => {
    const docs = [content('a', '内容 A', '文档 A'), content('b', '内容 B', '文档 B')];
    const citations = buildCitations(docs);
    expect(citations.map((citation) => citation.index)).toEqual([1, 2]);
    expect(citations[0]).toEqual({
      index: 1,
      token: 'a',
      title: '文档 A',
      url: 'https://example.feishu.cn/wiki/a',
    });

    const prompt = formatDocContext(docs);
    expect(prompt).toContain('[1] 文档 A');
    expect(prompt).toContain('出处：https://example.feishu.cn/wiki/a');
    expect(prompt).toContain('内容 B');
  });

  it('没有资料时提示词为空串，交给调用方回答“没有找到”（F8-09）', () => {
    expect(formatDocContext([])).toBe('');
  });
});
