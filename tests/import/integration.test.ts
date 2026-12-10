import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Workbook } from 'exceljs';
import { describe, expect, it } from 'vitest';
import type { FileTypeSpec } from '../../compute/src/core/config.js';
import { loadConfig } from '../../compute/src/core/config.js';
import { isMissing, parseText } from '../../compute/src/core/numbers.js';
import { todayInShanghai } from '../../compute/src/core/time.js';
import { parseExportDate, parseImportFile } from '../../compute/src/modules/import/index.js';

const EXPORT_DIR = 'D:\\店小秘导出';
const hasExportDir = existsSync(EXPORT_DIR);
const config = loadConfig({ env: {} });

function specOf(id: string): FileTypeSpec {
  const spec = config.fileSchemas.types.find((type) => type.id === id);
  if (spec === undefined) {
    throw new Error(`missing file schema: ${id}`);
  }
  return spec;
}

function latestFile(prefix: string): string | null {
  const names = readdirSync(EXPORT_DIR).filter(
    (name) => name.startsWith(prefix) && name.endsWith('.xlsx'),
  );
  let best: { name: string; date: string } | null = null;
  for (const name of names) {
    const date = parseExportDate(name);
    if (date === null) {
      continue;
    }
    if (best === null || date > best.date || (date === best.date && name > best.name)) {
      best = { name, date };
    }
  }
  return best?.name ?? null;
}

/** 独立于解析器，按源文件重新数一遍数据行（去掉合计行和同日期重复）。 */
async function expectedRowCount(buffer: Buffer, spec: FileTypeSpec): Promise<number> {
  const workbook = new Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const worksheet = workbook.worksheets[0];
  if (worksheet === undefined) {
    return 0;
  }

  const headerRow = worksheet.getRow(1);
  const indexByHeader = new Map<string, number>();
  for (let index = 1; index <= worksheet.columnCount; index += 1) {
    const text = parseText(headerRow.getCell(index).value);
    if (text !== null) {
      indexByHeader.set(text, index);
    }
  }
  const indexByField = new Map<string, number>();
  for (const [header, column] of Object.entries(spec.columns)) {
    const index = indexByHeader.get(header);
    if (index !== undefined) {
      indexByField.set(column.field, index);
    }
  }

  const dates = new Set<string>();
  let count = 0;
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const values = new Map<string, unknown>();
    for (const [field, index] of indexByField) {
      values.set(field, row.getCell(index).value);
    }
    if ([...values.values()].every((value) => isMissing(value))) {
      continue;
    }
    const skip = spec.skipRowWhen;
    if (skip !== undefined && parseText(values.get(skip.field)) === skip.equals) {
      continue;
    }
    count += 1;
    if (spec.dateField !== undefined) {
      dates.add(String(parseText(values.get(spec.dateField)) ?? ''));
    }
  }
  return spec.dateField === undefined ? count : dates.size;
}

const CASES = [
  { id: 'shopDaily', prefix: '店铺日汇总_' },
  { id: 'platformProfit', prefix: '平台利润_' },
  { id: 'salesStats', prefix: '销量统计_' },
] as const;

describe.skipIf(!hasExportDir)('real export integration', () => {
  for (const testCase of CASES) {
    it(`parses the latest ${testCase.id} file`, async () => {
      const fileName = latestFile(testCase.prefix);
      expect(fileName).not.toBeNull();
      if (fileName === null) {
        return;
      }

      const buffer = readFileSync(path.join(EXPORT_DIR, fileName));
      const spec = specOf(testCase.id);
      const result = await parseImportFile(
        { fileName, buffer },
        { config, today: todayInShanghai() },
      );

      expect(result.ok).toBe(true);
      expect(result.typeId).toBe(testCase.id);
      expect(result.rows).toHaveLength(await expectedRowCount(buffer, spec));

      if (testCase.id === 'platformProfit') {
        expect(result.rows.every((row) => row['accountingDate'] !== '合计')).toBe(true);
      }
      if (testCase.id === 'salesStats') {
        for (const row of result.rows) {
          expect(typeof row['skuId']).toBe('string');
          expect(String(row['skuId'])).not.toContain('.');
        }
      }
    });
  }
});
