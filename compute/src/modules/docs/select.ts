/** F8 知识库检索的纯函数：作废过滤、选文档、按段落截断、出处与提示词拼接（EP-F8-03）。 */
import { AppError } from '../../core/errors.js';

/** F8-07：标题带此前缀的文档视作废，检索时过滤。 */
export const OBSOLETE_PREFIX = '【作废】';

/** F8-03：一次最多选 3 份文档。 */
export const MAX_DOCS = 3;

/** F8-05：单次放进提示词的资料约 2 万字。 */
export const MAX_DOC_CHARS = 20_000;

/** 目录项：标题和摘要供选文档，token/url 供读全文和给出处（F8-03）。 */
export interface DocCatalogEntry {
  token: string;
  title: string;
  summary: string;
  url: string;
  obsolete: boolean;
}

/** 读到的文档全文。 */
export interface DocContent {
  token: string;
  title: string;
  url: string;
  content: string;
}

export interface DocCitation {
  /** 与 formatDocContext 里的编号一致，从 1 开始。 */
  index: number;
  token: string;
  title: string;
  url: string;
}

export interface TruncatedDocs {
  documents: DocContent[];
  truncated: boolean;
}

/** 只用于提问的通用词，参与相关度打分会把所有文档都拉进来。 */
const STOP_TERMS = new Set([
  '知识',
  '识库',
  '文档',
  '内容',
  '资料',
  '里面',
  '有没有',
  '没有',
  '关于',
  '怎么',
  '如何',
  '什么',
  '哪些',
  '哪里',
  '是否',
  '可以',
  '需要',
  '请问',
  '一下',
  '我们',
  '你们',
  '他们',
  '这个',
  '那个',
  '以及',
  '还有',
  '多少',
  '为什',
  '时候',
]);

export function isObsoleteTitle(title: string): boolean {
  return title.trimStart().startsWith(OBSOLETE_PREFIX);
}

/** F8-07：作废文档不参与选文档，也不引用；按标题前缀判断，兼容目录已带标记的情况。 */
export function filterObsolete(catalog: DocCatalogEntry[]): DocCatalogEntry[] {
  return catalog.filter((doc) => !doc.obsolete && !isObsoleteTitle(doc.title));
}

/** 把问题切成可比较的词：英文/数字整词，中文取 2~4 字片段（不建向量库，F8-06）。 */
function termsOf(question: string): string[] {
  const terms = new Set<string>();
  const normalized = question.toLowerCase();
  for (const match of normalized.matchAll(/[\p{Script=Han}a-z0-9]+/gu)) {
    const chunk = match[0];
    if (/^[a-z0-9]+$/.test(chunk)) {
      if (chunk.length >= 2) {
        terms.add(chunk);
      }
      continue;
    }
    const chars = Array.from(chunk);
    const maxSize = Math.min(4, chars.length);
    for (let size = 2; size <= maxSize; size += 1) {
      for (let start = 0; start + size <= chars.length; start += 1) {
        const gram = chars.slice(start, start + size).join('');
        if (!STOP_TERMS.has(gram)) {
          terms.add(gram);
        }
      }
    }
  }
  return [...terms];
}

function relevanceOf(entry: DocCatalogEntry, terms: string[]): number {
  const title = entry.title.toLowerCase();
  const summary = entry.summary.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (title.includes(term)) {
      score += term.length * 3;
    }
    if (summary.includes(term)) {
      score += term.length;
    }
  }
  return score;
}

/**
 * F8-03：按标题/摘要相关度稳定排序，最多取 maxDocs 份。
 * 问题为空时按目录顺序取前几份；没有相关文档时返回空数组，由调用方回答“没有找到”（F8-09）。
 */
export function selectDocs(
  catalog: DocCatalogEntry[],
  question: string,
  maxDocs: number = MAX_DOCS,
): DocCatalogEntry[] {
  const limit = Math.max(0, Math.floor(Number.isFinite(maxDocs) ? maxDocs : MAX_DOCS));
  if (limit === 0) {
    return [];
  }
  const candidates = filterObsolete(catalog);
  const terms = termsOf(question);
  if (terms.length === 0) {
    return candidates.slice(0, limit);
  }
  const scored = candidates
    .map((doc, position) => ({ doc, position, score: relevanceOf(doc, terms) }))
    .filter((entry) => entry.score > 0);
  scored.sort((left, right) => right.score - left.score || left.position - right.position);
  return scored.slice(0, limit).map((entry) => entry.doc);
}

interface ParagraphCut {
  text: string;
  shortened: boolean;
}

/** 按整段截取；第一段就超限时才按字符硬切，避免返回空内容。 */
function takeParagraphs(content: string, allowance: number): ParagraphCut {
  if (content.length <= allowance) {
    return { text: content, shortened: false };
  }
  if (allowance <= 0) {
    return { text: '', shortened: content.length > 0 };
  }
  let taken = '';
  for (const paragraph of content.split('\n')) {
    const candidate = taken === '' ? paragraph : `${taken}\n${paragraph}`;
    if (candidate.length > allowance) {
      break;
    }
    taken = candidate;
  }
  if (taken === '') {
    return { text: content.slice(0, allowance), shortened: true };
  }
  return { text: taken, shortened: true };
}

/**
 * F8-05：把全文压到 maxChars 以内，按段落截取，标题和出处原样保留。
 * 预算在各文档间均分，但短文档用不完的额度会让给后面的文档，避免浪费。
 */
export function truncateDocs(docs: DocContent[], maxChars: number = MAX_DOC_CHARS): TruncatedDocs {
  if (!Number.isFinite(maxChars)) {
    throw new AppError('bad_request', '资料字数上限必须是有限数字');
  }
  let remaining = Math.max(0, Math.floor(maxChars));
  let truncated = false;
  const documents: DocContent[] = [];
  for (let index = 0; index < docs.length; index += 1) {
    const doc = docs[index];
    if (doc === undefined) {
      continue;
    }
    const share = Math.floor(remaining / (docs.length - index));
    let reserve = 0;
    for (let next = index + 1; next < docs.length; next += 1) {
      reserve += Math.min(docs[next]?.content.length ?? 0, share);
    }
    const allowance = Math.max(0, Math.min(doc.content.length, remaining - reserve));
    const cut = takeParagraphs(doc.content, allowance);
    if (cut.shortened) {
      truncated = true;
    }
    remaining -= cut.text.length;
    documents.push({
      token: doc.token,
      title: doc.title,
      url: doc.url,
      content: cut.text,
    });
  }
  return { documents, truncated };
}

/** F8-04 的摘要：取正文第一段非空文字，供目录选文档。 */
export function summarizeDoc(content: string, maxLength = 80): string {
  for (const line of content.split(/\r?\n/)) {
    const text = line.replace(/^#+\s*/, '').trim();
    if (text === '') {
      continue;
    }
    if (text.length <= maxLength) {
      return text;
    }
    return `${text.slice(0, maxLength)}…`;
  }
  return '';
}

/** 出处：编号与 formatDocContext 一致，回答模板据此标注（EP-F8-04）。 */
export function buildCitations(docs: DocContent[]): DocCitation[] {
  return docs.map((doc, index) => ({
    index: index + 1,
    token: doc.token,
    title: doc.title,
    url: doc.url,
  }));
}

/** 拼进提示词的资料正文；没有资料时返回空串，调用方回答“没有找到”（F8-09）。 */
export function formatDocContext(docs: DocContent[]): string {
  return docs
    .map((doc, index) =>
      [`[${index + 1}] ${doc.title}`, `出处：${doc.url}`, doc.content].join('\n'),
    )
    .join('\n\n');
}
