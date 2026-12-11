/** 导入写前的纯函数闸门：文件识别、导出日期保护、新 SKC、ZIP 哈希去重（F2-02、F2-09、F2-11、F2-18）。 */

import { createHash } from 'node:crypto';
import { parseExportDate } from './identity.js';

/** 四类文件的前缀（F2-02），与 config/file-schemas.json 的 prefix 一致。 */
export const FILE_PREFIXES = {
  shopDaily: '店铺日汇总_',
  platformProfit: '平台利润_',
  salesStats: '销量统计_',
  inventory: '库存全量_',
} as const;

export type FileKind = keyof typeof FILE_PREFIXES;

export type ClassifiedKind = FileKind | 'unknown';

export interface Classification {
  kind: ClassifiedKind;
  fileName: string;
  /** 已知类型的前缀；认不出时为 null。 */
  prefix: string | null;
  /** 文件名里的导出日期（YYYY-MM-DD）；没有或非法为 null。 */
  exportDate: string | null;
  /** 认不出时的明确原因，写进导入记录与回复；认出时为 null。 */
  reason: string | null;
}

const KIND_ORDER: FileKind[] = ['shopDaily', 'platformProfit', 'salesStats', 'inventory'];

/** 只看文件名，不带目录。 */
function baseName(fileName: string): string {
  return fileName.replace(/\\/g, '/').split('/').pop() ?? fileName;
}

/**
 * F2-02：按文件名前缀识别类型，不看扩展名。
 * 多个前缀同时命中取最长；一个都不命中返回 kind='unknown' 并在 reason 里列出支持的前缀。
 */
export function classifyByFileName(fileName: string): Classification {
  const name = baseName(String(fileName ?? '').trim());
  const exportDate = parseExportDate(name);
  if (name === '') {
    return {
      kind: 'unknown',
      fileName: name,
      prefix: null,
      exportDate: null,
      reason: '缺少文件名：请在文件名开头带上类型前缀',
    };
  }
  if (name.startsWith('.')) {
    // macOS 压缩时会顺带写入 __MACOSX/.DS_Store 之类的资源文件。
    return {
      kind: 'unknown',
      fileName: name,
      prefix: null,
      exportDate,
      reason: `系统隐藏文件，已忽略：${name}`,
    };
  }
  let matched: FileKind | null = null;
  for (const kind of KIND_ORDER) {
    const prefix = FILE_PREFIXES[kind];
    if (!name.startsWith(prefix)) {
      continue;
    }
    if (matched === null || prefix.length > FILE_PREFIXES[matched].length) {
      matched = kind;
    }
  }
  if (matched === null) {
    const accepted = KIND_ORDER.map((kind) => FILE_PREFIXES[kind]).join('、');
    return {
      kind: 'unknown',
      fileName: name,
      prefix: null,
      exportDate,
      reason: `文件名必须以 ${accepted} 之一开头，收到的是 ${name}`,
    };
  }
  return {
    kind: matched,
    fileName: name,
    prefix: FILE_PREFIXES[matched],
    exportDate,
    reason: null,
  };
}

/**
 * F2-11：旧导出的文件不得覆盖新导出已写入的行。
 * 入参均为文件名里的导出日期（YYYY-MM-DD）。没有已写入数据时可以写入；
 * 传入日期缺失时不能证明更新，不覆盖；同日重复导入按幂等处理（可覆盖）。
 */
export function shouldOverwrite(
  existingExportDate: string | null,
  incomingExportDate: string | null,
): boolean {
  if (existingExportDate === null || existingExportDate === '') {
    return true;
  }
  if (incomingExportDate === null || incomingExportDate === '') {
    return false;
  }
  return incomingExportDate >= existingExportDate;
}

export interface SkcRowLike {
  skc: string;
  [field: string]: unknown;
}

export interface MasterRowLike {
  skc: string;
  [field: string]: unknown;
}

/**
 * F2-18：商品主数据里没有的 SKC 自动补一行。
 * 只比较 SKC（去首尾空白、区分大小写），按出现顺序返回，不重复。
 */
export function collectNewSkc(
  rows: ReadonlyArray<SkcRowLike>,
  masterRows: ReadonlyArray<MasterRowLike>,
): string[] {
  const known = new Set<string>();
  for (const row of masterRows) {
    const skc = typeof row.skc === 'string' ? row.skc.trim() : '';
    if (skc !== '') {
      known.add(skc);
    }
  }
  const seen = new Set<string>();
  const fresh: string[] = [];
  for (const row of rows) {
    const skc = typeof row.skc === 'string' ? row.skc.trim() : '';
    if (skc === '' || known.has(skc) || seen.has(skc)) {
      continue;
    }
    seen.add(skc);
    fresh.push(skc);
  }
  return fresh;
}

/**
 * F2-09：sha256 十六进制摘要。只给定内容时就是整份文件的哈希（普通导入）；
 * 传 ZIP 内每个成员的内容（按名称排序）时，解压后重新压缩的同一份库存 ZIP 也得到同一哈希。
 */
export function hashBytes(
  buffer: Buffer | Uint8Array,
  insideZip?: ReadonlyArray<{ name: string; content: Buffer | Uint8Array }>,
): string {
  const digest = createHash('sha256');
  if (insideZip === undefined) {
    digest.update(buffer);
    return digest.digest('hex');
  }
  const members = [...insideZip].sort((left, right) => (left.name < right.name ? -1 : 1));
  digest.update(`members:${members.length}\n`);
  for (const member of members) {
    const chunk = Buffer.from(member.content);
    digest.update(`${member.name}\u0000${chunk.length}\u0000`);
    digest.update(chunk);
  }
  return digest.digest('hex');
}

/** F2-03：库存全量按 ZIP 上传；扩展名不区分大小写，忽略目录。 */
export function isZipFileName(fileName: string): boolean {
  return /\.zip$/i.test(baseName(String(fileName ?? '').trim()));
}
