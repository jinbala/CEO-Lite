import { Workbook } from 'exceljs';
import { describe, expect, it } from 'vitest';
import type { FileTypeSpec } from '../../compute/src/core/config.js';
import { loadConfig } from '../../compute/src/core/config.js';
import { ISSUE } from '../../compute/src/core/issue-codes.js';
import {
  contentHash,
  detectFileType,
  parseExportDate,
  parseImportFile,
  parseWorkbook,
  shouldOverwrite,
} from '../../compute/src/modules/import/index.js';

const config = loadConfig({ env: {} });
const TODAY = '2026-12-10';

function specOf(id: string): FileTypeSpec {
  const spec = config.fileSchemas.types.find((type) => type.id === id);
  if (spec === undefined) {
    throw new Error(`missing file schema: ${id}`);
  }
  return spec;
}

function headers(spec: FileTypeSpec): string[] {
  return Object.keys(spec.columns);
}

function dataRow(spec: FileTypeSpec, values: Record<string, unknown>): unknown[] {
  return Object.entries(spec.columns).map(([, column]) => values[column.field] ?? null);
}

function withoutColumn(
  spec: FileTypeSpec,
  excludedHeader: string,
  values: Record<string, unknown>,
): { headers: string[]; row: unknown[] } {
  const entries = Object.entries(spec.columns).filter(([header]) => header !== excludedHeader);
  return {
    headers: entries.map(([header]) => header),
    row: entries.map(([, column]) => values[column.field] ?? null),
  };
}

async function makeXlsx(sheets: Array<{ name: string; rows: unknown[][] }>): Promise<Buffer> {
  const workbook = new Workbook();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    for (const row of sheet.rows) {
      worksheet.addRow(row);
    }
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}

describe('detectFileType and parseExportDate', () => {
  it('identifies prefixes and reads export dates', () => {
    expect(detectFileType('店铺日汇总_20261209.xlsx', config.fileSchemas)?.id).toBe('shopDaily');
    expect(detectFileType('库存全量_20261210_100510_part-1.xlsx', config.fileSchemas)?.id).toBe(
      'inventory',
    );
    expect(detectFileType('未知类型_20261209.xlsx', config.fileSchemas)).toBeNull();
    expect(parseExportDate('店铺日汇总_20261209.xlsx')).toBe('2026-12-09');
    expect(parseExportDate('库存全量_20261210_100510_part-1.xlsx')).toBe('2026-12-10');
    expect(parseExportDate('店铺日汇总.xlsx')).toBeNull();
    expect(parseExportDate('店铺日汇总_20261301.xlsx')).toBeNull();
  });
});

describe('parseWorkbook', () => {
  it('parses shop daily rows and converts types', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx([
      {
        name: 'dianpuyeji_2026-12-03-2026-12-0',
        rows: [
          headers(spec),
          dataRow(spec, {
            date: '2026-12-07',
            customers: 3,
            orders: 2,
            grossAmount: 19.28,
            paidAmount: 19.28,
            paidOrders: 1,
            paidCustomers: 0,
            refundAmount: 0,
            refundOrders: 0,
            refundCustomers: 0,
            avgOrderValue: 0,
          }),
        ],
      },
    ]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['date']).toBe('2026-12-07');
    expect(rows[0]?.['orders']).toBe(2);
    expect(rows[0]?.['paidAmount']).toBe(19.28);
  });

  it('reports a missing column as a structural error', async () => {
    const spec = specOf('shopDaily');
    const projected = withoutColumn(spec, '订单量', {
      date: '2026-12-07',
      paidAmount: 10,
    });
    const buffer = await makeXlsx([
      { name: 'dianpuyeji', rows: [projected.headers, projected.row] },
    ]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(false);
    expect(rows).toHaveLength(0);
    expect(report.issues.map((issue) => issue.code)).toContain(ISSUE.missingColumn);
  });

  it('rejects a future date', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx([
      {
        name: 'dianpuyeji',
        rows: [headers(spec), dataRow(spec, { date: '2026-12-11', orders: 1, paidAmount: 1 })],
      },
    ]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(false);
    expect(rows).toHaveLength(0);
    expect(report.issues.map((issue) => issue.code)).toContain(ISSUE.futureDate);
  });

  it('treats "--" as a missing value without dropping the row', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx([
      {
        name: 'dianpuyeji',
        rows: [
          headers(spec),
          dataRow(spec, {
            date: '2026-12-07',
            orders: 1,
            paidAmount: 10,
            grossAmount: '--',
          }),
        ],
      },
    ]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['grossAmount']).toBeNull();
  });

  it('keeps leading zeros and long SKU IDs as text', async () => {
    const spec = specOf('salesStats');
    const buffer = await makeXlsx([
      {
        name: 'xiaoliangtongji_2026-12-03-2026-12-09',
        rows: [
          headers(spec),
          dataRow(spec, { skuId: '0012345', paidUnits: 3 }),
          dataRow(spec, { skuId: '12345678901234567890', paidUnits: 1 }),
        ],
      },
    ]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(true);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.['skuId']).toBe('0012345');
    expect(typeof rows[0]?.['skuId']).toBe('string');
    expect(rows[1]?.['skuId']).toBe('12345678901234567890');
  });

  it('skips the platform profit total row', async () => {
    const spec = specOf('platformProfit');
    const buffer = await makeXlsx([
      {
        name: 'profit',
        rows: [
          headers(spec),
          dataRow(spec, { accountingDate: '合计', profit: 284.2 }),
          dataRow(spec, { accountingDate: '2026-12-09', profit: 29.51 }),
          dataRow(spec, { accountingDate: '2026-12-08', profit: -102.97 }),
        ],
      },
    ]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(true);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row['accountingDate'])).toEqual(['2026-12-09', '2026-12-08']);
    expect(report.issues.map((issue) => issue.code)).not.toContain(ISSUE.badDate);
  });

  it('keeps the last shop daily row for the same date', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx([
      {
        name: 'dianpuyeji',
        rows: [
          headers(spec),
          dataRow(spec, { date: '2026-12-07', orders: 1, paidAmount: 1 }),
          dataRow(spec, { date: '2026-12-07', orders: 5, paidAmount: 5 }),
        ],
      },
    ]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['orders']).toBe(5);
    expect(report.issues.map((issue) => issue.code)).toContain(ISSUE.duplicateKey);
  });

  it('reads the sales window from full and Excel-truncated sheet names', async () => {
    const spec = specOf('salesStats');
    const row = [headers(spec), dataRow(spec, { skuId: '100', paidUnits: 1 })];
    const full = await makeXlsx([{ name: 'xiaoliangtongji_2026-12-03-2026-12-09', rows: row }]);
    const truncated = await makeXlsx([{ name: 'xiaoliangtongji_2026-12-03-2026', rows: row }]);

    const fullResult = await parseWorkbook(full, spec, { today: TODAY });
    const truncatedResult = await parseWorkbook(truncated, spec, { today: TODAY });
    expect(fullResult.report.ok).toBe(true);
    expect(fullResult.rows[0]?.['windowStart']).toBe('2026-12-03');
    expect(fullResult.rows[0]?.['windowEnd']).toBe('2026-12-09');
    expect(truncatedResult.report.ok).toBe(true);
    expect(truncatedResult.rows[0]?.['windowStart']).toBe('2026-12-03');
    expect(truncatedResult.rows[0]?.['windowEnd']).toBe('2026-12-09');
  });

  it('reports window_not_found when the sheet name has no range', async () => {
    const spec = specOf('salesStats');
    const buffer = await makeXlsx([
      {
        name: 'xiaoliangtongji',
        rows: [headers(spec), dataRow(spec, { skuId: '100', paidUnits: 1 })],
      },
    ]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(false);
    expect(rows).toHaveLength(1);
    expect(report.issues.map((issue) => issue.code)).toContain(ISSUE.windowNotFound);
  });

  it('reports an empty file when there are only headers', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx([{ name: 'dianpuyeji', rows: [headers(spec)] }]);

    const { rows, report } = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(report.ok).toBe(false);
    expect(rows).toHaveLength(0);
    expect(report.issues.map((issue) => issue.code)).toContain(ISSUE.emptyFile);
  });
});

describe('contentHash and shouldOverwrite', () => {
  it('hashes buffers stably', () => {
    const buffer = Buffer.from('ceo-lite');
    expect(contentHash(buffer)).toBe(contentHash(Buffer.from('ceo-lite')));
    expect(contentHash(buffer)).toMatch(/^[0-9a-f]{64}$/);
    expect(contentHash(buffer)).not.toBe(contentHash(Buffer.from('ceo-lite-2')));
  });

  it('only overwrites with an equal or newer export', () => {
    expect(shouldOverwrite(null, '2026-12-09')).toBe(true);
    expect(shouldOverwrite('2026-12-09', '2026-12-08')).toBe(false);
    expect(shouldOverwrite('2026-12-09', '2026-12-10')).toBe(true);
    expect(shouldOverwrite('2026-12-09', '2026-12-09')).toBe(true);
    expect(shouldOverwrite('2026-12-09', null)).toBe(false);
  });
});

describe('parseImportFile', () => {
  it('returns type, export date, rows and hash for a known file', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx([
      {
        name: 'dianpuyeji',
        rows: [headers(spec), dataRow(spec, { date: '2026-12-07', orders: 1, paidAmount: 1 })],
      },
    ]);
    const result = await parseImportFile(
      { fileName: '店铺日汇总_20261209.xlsx', buffer },
      { config, today: TODAY },
    );

    expect(result.ok).toBe(true);
    expect(result.typeId).toBe('shopDaily');
    expect(result.exportDate).toBe('2026-12-09');
    expect(result.rows).toHaveLength(1);
    expect(result.contentHash).toBe(contentHash(buffer));
  });

  it('rejects an unknown file type', async () => {
    const buffer = Buffer.from('not-a-workbook');
    const result = await parseImportFile(
      { fileName: '未知类型_20261209.xlsx', buffer },
      { config, today: TODAY },
    );

    expect(result.ok).toBe(false);
    expect(result.typeId).toBeNull();
    expect(result.report.issues.map((issue) => issue.code)).toContain(ISSUE.unknownFileType);
    expect(result.contentHash).toBe(contentHash(buffer));
  });
});
