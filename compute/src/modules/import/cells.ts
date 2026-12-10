/** 表头绑定与单元格类型转换；列名只从 FileTypeSpec 读取（E-06）。 */

import type { CellValue, Row, Worksheet } from 'exceljs';
import type { FieldType, FileTypeSpec } from '../../core/config.js';
import { isMissing, parseInteger, parseNumber, parseText } from '../../core/numbers.js';
import { isValidDateString } from '../../core/time.js';
import type { FieldValue } from '../../core/types.js';

export interface HeaderBinding {
  field: string;
  type: FieldType;
  index: number;
}

export interface HeaderBindings {
  bindings: HeaderBinding[];
  missing: Array<{ field: string; header: string }>;
}

/** 第一行是表头；按 spec.columns 的中文列名找到列号，缺列单独返回。 */
export function bindColumns(worksheet: Worksheet, spec: FileTypeSpec): HeaderBindings {
  const indexByHeader = new Map<string, number>();
  const headerRow = worksheet.getRow(1);
  for (let index = 1; index <= worksheet.columnCount; index += 1) {
    const text = parseText(headerRow.getCell(index).value);
    if (text !== null && !indexByHeader.has(text)) {
      indexByHeader.set(text, index);
    }
  }

  const bindings: HeaderBinding[] = [];
  const missing: Array<{ field: string; header: string }> = [];
  for (const [header, column] of Object.entries(spec.columns)) {
    const index = indexByHeader.get(header);
    if (index === undefined) {
      missing.push({ field: column.field, header });
      continue;
    }
    bindings.push({ field: column.field, type: column.type, index });
  }
  return { bindings, missing };
}

export function findBinding(bindings: HeaderBinding[], field: string): HeaderBinding | undefined {
  return bindings.find((binding) => binding.field === field);
}

function toDateString(raw: CellValue): string | null {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
  }
  const text = parseText(raw);
  return text !== null && isValidDateString(text) ? text : null;
}

export interface ConvertedCell {
  value: FieldValue;
  invalidDate: boolean;
}

export function convertCell(raw: CellValue, type: FieldType): ConvertedCell {
  if (type === 'date') {
    if (isMissing(raw)) {
      return { value: null, invalidDate: false };
    }
    const value = toDateString(raw);
    return { value, invalidDate: value === null };
  }
  if (type === 'number') {
    return { value: parseNumber(raw), invalidDate: false };
  }
  if (type === 'integer') {
    return { value: parseInteger(raw), invalidDate: false };
  }
  return { value: parseText(raw), invalidDate: false };
}

export function rowIsEmpty(row: Row, bindings: HeaderBinding[]): boolean {
  return bindings.every((binding) => isMissing(row.getCell(binding.index).value));
}
