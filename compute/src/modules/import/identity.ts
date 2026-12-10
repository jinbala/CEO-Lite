/** 文件识别、导出日期、内容哈希与覆盖判定（F2-02、F2-09、F2-11）。 */

import { createHash } from 'node:crypto';
import type { AppConfig, FileTypeSpec } from '../../core/config.js';
import { isValidDateString } from '../../core/time.js';

/** 文件名里的导出日期：类型_YYYYMMDD[_HHMMSS_part-N].xlsx。 */
const EXPORT_DATE_PATTERN = /_(\d{4})(\d{2})(\d{2})(?:_|\.|$)/;

/** 按文件名前缀识别类型；多个前缀同时命中时取最长前缀。 */
export function detectFileType(
  fileName: string,
  schemas: AppConfig['fileSchemas'],
): FileTypeSpec | null {
  const normalized = fileName.trim();
  let matched: FileTypeSpec | null = null;
  for (const spec of schemas.types) {
    if (!normalized.startsWith(spec.prefix)) {
      continue;
    }
    if (matched === null || spec.prefix.length > matched.prefix.length) {
      matched = spec;
    }
  }
  return matched;
}

/** 从文件名取导出日期并转成 YYYY-MM-DD；取不到或日期非法返回 null。 */
export function parseExportDate(fileName: string): string | null {
  const baseName = fileName.replace(/\\/g, '/').split('/').pop() ?? fileName;
  const match = EXPORT_DATE_PATTERN.exec(baseName);
  if (match === null) {
    return null;
  }
  const value = `${match[1]}-${match[2]}-${match[3]}`;
  return isValidDateString(value) ? value : null;
}

/** sha256 十六进制摘要，用于识别重复文件（F2-09）。 */
export function contentHash(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * F2-11：旧导出文件不得覆盖新导出已写入的行。
 * 入参是文件名里的导出日期（YYYY-MM-DD）；没有已写入数据时可以写入，
 * 入参日期缺失或比已有数据旧时不覆盖，同日重复导入视为幂等覆盖。
 */
export function shouldOverwrite(
  existingExportDate: string | null,
  incomingExportDate: string | null,
): boolean {
  if (existingExportDate === null) {
    return true;
  }
  if (incomingExportDate === null) {
    return false;
  }
  return incomingExportDate >= existingExportDate;
}
