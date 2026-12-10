/** XLSX 解析与校验（F2-04 ~ F2-08、F2-10、F2-12）。 */

import type { CellValue } from 'exceljs';
import ExcelJS from 'exceljs';
import type { AppConfig, FileTypeSpec } from '../../core/config.js';
import type { IssueCode } from '../../core/issue-codes.js';
import { ISSUE } from '../../core/issue-codes.js';
import { createLogger } from '../../core/logger.js';
import { parseText } from '../../core/numbers.js';
import type { ParsedRow, ValidationIssue, ValidationReport } from '../../core/types.js';
import { bindColumns, convertCell, findBinding, rowIsEmpty } from './cells.js';
import { contentHash, detectFileType, parseExportDate } from './identity.js';
import { parseWindowFromSheetName } from './sheet-window.js';

const logger = createLogger({ module: 'import' });

const STRUCTURAL_CODES: ReadonlySet<string> = new Set([
  ISSUE.unknownFileType,
  ISSUE.missingColumn,
  ISSUE.emptyFile,
  ISSUE.badFile,
  ISSUE.windowNotFound,
]);

function makeIssue(
  code: IssueCode,
  message: string,
  extra: { row?: number; field?: string; value?: string | number | boolean | null } = {},
): ValidationIssue {
  const issue: ValidationIssue = { code, message };
  if (extra.row !== undefined) {
    issue.row = extra.row;
  }
  if (extra.field !== undefined) {
    issue.field = extra.field;
  }
  if (extra.value !== undefined) {
    issue.value = extra.value;
  }
  return issue;
}

function cellText(raw: CellValue): string | null {
  return parseText(raw);
}

/**
 * F2-08：同一日期保留最后一行。只对带日期字段的表去重，
 * 避免把库存表里重复的 SKU ID（F2-13 的结构性错误）悄悄吞掉。
 */
function dedupeRows(
  rows: Array<{ row: ParsedRow; excelRow: number }>,
  spec: FileTypeSpec,
  issues: ValidationIssue[],
): Array<{ row: ParsedRow; excelRow: number }> {
  if (spec.dateField === undefined || spec.uniqueKey.length === 0) {
    return rows;
  }
  const indexByKey = new Map<string, number>();
  const result: Array<{ row: ParsedRow; excelRow: number }> = [];
  for (const item of rows) {
    const key = spec.uniqueKey.map((field) => String(item.row[field] ?? '')).join('\u0000');
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, result.length);
      result.push(item);
      continue;
    }
    const existing = result[existingIndex];
    if (existing !== undefined) {
      issues.push(
        makeIssue(ISSUE.duplicateKey, '同一唯一键重复，保留最后一行', {
          row: existing.excelRow,
          field: spec.uniqueKey.join(','),
        }),
      );
    }
    result[existingIndex] = item;
  }
  return result;
}

export async function parseWorkbook(
  buffer: Buffer,
  spec: FileTypeSpec,
  options: { today: string },
): Promise<{ rows: ParsedRow[]; report: ValidationReport }> {
  // exceljs 是 CommonJS 包：ESM 下只能用默认导入，用具名导入在 Node 运行时会报 SyntaxError。
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    return {
      rows: [],
      report: {
        ok: false,
        issues: [makeIssue(ISSUE.badFile, '无法读取 XLSX 文件，请重新导出')],
      },
    };
  }

  const worksheet = workbook.worksheets[0];
  if (worksheet === undefined) {
    return {
      rows: [],
      report: { ok: false, issues: [makeIssue(ISSUE.emptyFile, '工作表为空')] },
    };
  }

  const { bindings, missing } = bindColumns(worksheet, spec);
  const issues: ValidationIssue[] = missing.map((item) =>
    makeIssue(ISSUE.missingColumn, `缺少列：${item.header}`, { field: item.field }),
  );
  if (issues.length > 0) {
    return { rows: [], report: { ok: false, issues } };
  }

  let windowStart: string | null = null;
  let windowEnd: string | null = null;
  if (spec.windowFromSheetName === true) {
    const window = parseWindowFromSheetName(worksheet.name);
    if (window === null) {
      issues.push(
        makeIssue(ISSUE.windowNotFound, '无法从工作表名读出统计窗口', {
          field: 'windowStart',
        }),
      );
    } else {
      windowStart = window.start;
      windowEnd = window.end;
    }
  }

  const dataRows: Array<{ row: ParsedRow; excelRow: number }> = [];
  let dataRowCount = 0;
  const skip = spec.skipRowWhen;

  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    if (rowIsEmpty(row, bindings)) {
      continue;
    }
    if (skip !== undefined) {
      const binding = findBinding(bindings, skip.field);
      if (binding !== undefined && parseText(row.getCell(binding.index).value) === skip.equals) {
        continue;
      }
    }

    dataRowCount += 1;
    const values: ParsedRow = {};
    let badDate = false;
    for (const binding of bindings) {
      const raw = row.getCell(binding.index).value;
      const converted = convertCell(raw, binding.type);
      if (converted.invalidDate) {
        badDate = true;
        issues.push(
          makeIssue(ISSUE.badDate, '日期必须是 YYYY-MM-DD', {
            row: rowNumber,
            field: binding.field,
            value: cellText(raw),
          }),
        );
      }
      values[binding.field] = converted.value;
    }
    if (badDate) {
      continue;
    }

    if (spec.dateField !== undefined) {
      const dateValue = values[spec.dateField];
      if (typeof dateValue === 'string' && dateValue > options.today) {
        issues.push(
          makeIssue(ISSUE.futureDate, '日期晚于今天，已拒收', {
            row: rowNumber,
            field: spec.dateField,
            value: dateValue,
          }),
        );
        continue;
      }
    }

    const missingField = spec.requiredFields.find(
      (field) => values[field] === null || values[field] === undefined,
    );
    if (missingField !== undefined) {
      issues.push(
        makeIssue(ISSUE.missingRequiredValue, `必填字段为空：${missingField}`, {
          row: rowNumber,
          field: missingField,
          value: values[missingField] ?? null,
        }),
      );
      continue;
    }

    if (spec.windowFromSheetName === true) {
      values['windowStart'] = windowStart;
      values['windowEnd'] = windowEnd;
    }
    dataRows.push({ row: values, excelRow: rowNumber });
  }

  if (dataRowCount === 0) {
    issues.push(makeIssue(ISSUE.emptyFile, '文件没有数据行'));
  }

  const rows = dedupeRows(dataRows, spec, issues).map((item) => item.row);
  const ok = rows.length > 0 && issues.every((issue) => !STRUCTURAL_CODES.has(issue.code));
  return { rows, report: { ok, issues } };
}

export async function parseImportFile(
  input: { fileName: string; buffer: Buffer },
  options: { config: AppConfig; today: string },
): Promise<{
  ok: boolean;
  typeId: string | null;
  exportDate: string | null;
  rows: ParsedRow[];
  report: ValidationReport;
  contentHash: string;
}> {
  const hash = contentHash(input.buffer);
  const exportDate = parseExportDate(input.fileName);
  const spec = detectFileType(input.fileName, options.config.fileSchemas);
  if (spec === null) {
    return {
      ok: false,
      typeId: null,
      exportDate,
      rows: [],
      report: {
        ok: false,
        issues: [makeIssue(ISSUE.unknownFileType, `无法识别的文件名：${input.fileName}`)],
      },
      contentHash: hash,
    };
  }

  const { rows, report } = await parseWorkbook(input.buffer, spec, { today: options.today });
  logger.info({
    event: 'import.parsed',
    typeId: spec.id,
    exportDate,
    rows: rows.length,
    ok: report.ok,
  });
  return {
    ok: report.ok,
    typeId: spec.id,
    exportDate,
    rows,
    report,
    contentHash: hash,
  };
}
