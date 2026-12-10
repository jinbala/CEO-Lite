import { Workbook } from 'exceljs';
import { describe, expect, it } from 'vitest';
import { type FileTypeSpec, loadConfig } from '../../compute/src/core/config.js';
import { ISSUE } from '../../compute/src/core/issue-codes.js';
import { parseImportFile, parseWorkbook } from '../../compute/src/modules/import/index.js';

const config = loadConfig({ env: {} });
const TODAY = '2026-12-10';

function specOf(id: string): FileTypeSpec {
  const spec = config.fileSchemas.types.find((type) => type.id === id);
  if (spec === undefined) {
    throw new Error(`missing file schema: ${id}`);
  }
  return spec;
}

function headerRow(spec: FileTypeSpec): string[] {
  return Object.keys(spec.columns);
}

function rowFor(spec: FileTypeSpec, values: Record<string, unknown>): unknown[] {
  return Object.entries(spec.columns).map(([, column]) => values[column.field] ?? null);
}

async function makeXlsx(name: string, rows: unknown[][]): Promise<Buffer> {
  const workbook = new Workbook();
  const worksheet = workbook.addWorksheet(name);
  for (const row of rows) {
    worksheet.addRow(row);
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}

describe('文件级错误', () => {
  it('无法读取的内容返回 bad_file，而不是抛异常', async () => {
    const result = await parseWorkbook(Buffer.from('not an xlsx'), specOf('shopDaily'), {
      today: TODAY,
    });
    expect(result.report.ok).toBe(false);
    expect(result.report.issues[0]?.code).toBe(ISSUE.badFile);
    expect(result.rows).toEqual([]);
  });

  it('认不出的文件名拒收并说明原因（F2-02）', async () => {
    const buffer = await makeXlsx('x', [['日期'], ['2026-12-01']]);
    const result = await parseImportFile(
      { fileName: '随便什么_20261209.xlsx', buffer },
      { config, today: TODAY },
    );
    expect(result.ok).toBe(false);
    expect(result.typeId).toBeNull();
    expect(result.report.issues[0]?.code).toBe(ISSUE.unknownFileType);
  });

  it('没有数据行返回 empty_file', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx('dianpuyeji', [headerRow(spec)]);
    const result = await parseWorkbook(buffer, spec, { today: TODAY });
    expect(result.report.ok).toBe(false);
    expect(result.report.issues.some((issue) => issue.code === ISSUE.emptyFile)).toBe(true);
  });
});

describe('行级校验', () => {
  it('日期格式不对的行跳过并记录字段与行号（F2-04）', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx('dianpuyeji', [
      headerRow(spec),
      rowFor(spec, { date: '2026/12/01', orders: 1, paidAmount: 10 }),
      rowFor(spec, { date: '2026-12-02', orders: 2, paidAmount: 20 }),
    ]);
    const result = await parseWorkbook(buffer, spec, { today: TODAY });

    expect(result.report.ok).toBe(true);
    expect(result.rows.map((row) => row['date'])).toEqual(['2026-12-02']);
    const issue = result.report.issues.find((item) => item.code === ISSUE.badDate);
    expect(issue?.field).toBe('date');
    expect(issue?.row).toBe(2);
  });

  it('晚于今天的日期整行拒收（F2-06）', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx('dianpuyeji', [
      headerRow(spec),
      rowFor(spec, { date: '2026-12-11', orders: 1, paidAmount: 10 }),
    ]);
    const result = await parseWorkbook(buffer, spec, { today: TODAY });

    expect(result.rows).toEqual([]);
    expect(result.report.issues.some((issue) => issue.code === ISSUE.futureDate)).toBe(true);
  });

  it('必填字段为空的行跳过并指出字段', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx('dianpuyeji', [
      headerRow(spec),
      rowFor(spec, { date: '2026-12-02', orders: '--', paidAmount: 20 }),
    ]);
    const result = await parseWorkbook(buffer, spec, { today: TODAY });

    expect(result.rows).toEqual([]);
    const issue = result.report.issues.find((item) => item.code === ISSUE.missingRequiredValue);
    expect(issue?.field).toBe('orders');
  });

  it('平台利润跳过"合计"行（F2-07）', async () => {
    const spec = specOf('platformProfit');
    const buffer = await makeXlsx('Temu全托管平台利润店铺(日汇总)', [
      headerRow(spec),
      rowFor(spec, { accountingDate: '合计', profit: 999 }),
      rowFor(spec, { accountingDate: '2026-12-01', profit: 1 }),
    ]);
    const result = await parseWorkbook(buffer, spec, { today: TODAY });

    expect(result.report.ok).toBe(true);
    expect(result.rows.map((row) => row['accountingDate'])).toEqual(['2026-12-01']);
  });

  it('同一日期保留最后一行（F2-08）', async () => {
    const spec = specOf('shopDaily');
    const buffer = await makeXlsx('dianpuyeji', [
      headerRow(spec),
      rowFor(spec, { date: '2026-12-01', orders: 1, paidAmount: 10 }),
      rowFor(spec, { date: '2026-12-01', orders: 2, paidAmount: 20 }),
    ]);
    const result = await parseWorkbook(buffer, spec, { today: TODAY });

    expect(result.report.ok).toBe(true);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.['orders']).toBe(2);
    expect(result.report.issues.some((issue) => issue.code === ISSUE.duplicateKey)).toBe(true);
  });

  it('销量统计的工作表名没有日期时给出 window_not_found', async () => {
    const spec = specOf('salesStats');
    const buffer = await makeXlsx('xiaoliangtongji', [
      headerRow(spec),
      rowFor(spec, { skuId: '24687638097', paidUnits: 5 }),
    ]);
    const result = await parseWorkbook(buffer, spec, { today: TODAY });

    expect(result.report.ok).toBe(false);
    expect(result.report.issues.some((issue) => issue.code === ISSUE.windowNotFound)).toBe(true);
  });
});
