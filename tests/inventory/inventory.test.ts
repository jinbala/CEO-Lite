import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addRestockFocusReason,
  getLastInventoryParseStats,
  type InventoryParseResult,
  parseInventoryBuffers,
  parseInventoryZip,
  RESTOCK_FOCUS_REASON,
  type SkcAggregate,
} from '../../compute/src/modules/inventory/index.js';
import { INVENTORY_HEADERS, makeInventoryXlsx, makeZip } from './fixtures.js';

const TODAY = '2026-12-10';
const OPTIONS = { today: TODAY, salesWindowDays: 7 };
const PART_1 = '库存全量_20261210_100510_part-1.xlsx';
const PART_2 = '库存全量_20261210_100510_part-2.xlsx';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'ceo-lite-inventory-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function parse(specs: Array<{ skuId: string; skc: string } & Record<string, unknown>>) {
  const buffer = await makeInventoryXlsx(specs);
  return parseInventoryBuffers([{ name: PART_1, buffer }], OPTIONS);
}

function aggregateOf(result: InventoryParseResult, skc: string): SkcAggregate {
  const found = result.aggregates.find((item) => item.skc === skc);
  if (found === undefined) {
    throw new Error(`缺少 SKC 汇总：${skc}`);
  }
  return found;
}

function issueCodes(result: InventoryParseResult): string[] {
  return result.report.issues.map((issue) => issue.code);
}

describe('库存汇总（F2-15）', () => {
  it('平台库存与销量按 SKC 汇总，SKC 数等于去重数', async () => {
    const result = await parse([
      { skuId: 'S1', skc: 'A', available: 2, shipped: 1, toBeShipped: 1, sales7d: 4 },
      { skuId: 'S2', skc: 'A', available: 5, shipped: 0, toBeShipped: 0, sales7d: 3 },
      { skuId: 'S3', skc: 'B', available: 10, shipped: 0, toBeShipped: 0, sales7d: 7 },
    ]);

    expect(result.report.ok).toBe(true);
    expect(result.report.issues).toEqual([]);
    expect(result.snapshotDate).toBe(TODAY);
    expect(result.skuCount).toBe(3);
    expect(result.skcCount).toBe(2);

    const a = aggregateOf(result, 'A');
    expect(a.platformStock).toBe(9);
    expect(a.sales7d).toBe(7);
    expect(a.dailySales).toBe(1);
    expect(a.sellableDays).toBe(9);
    expect(a.skuCount).toBe(2);

    const b = aggregateOf(result, 'B');
    expect(b.platformStock).toBe(10);
    expect(b.dailySales).toBe(1);
    expect(b.sellableDays).toBe(10);
  });

  it('日均为 0 时不出可售天数，日均非 0 时按 库存 ÷ 日均 计算', async () => {
    const result = await parse([
      { skuId: 'S1', skc: 'A', available: 10, sales7d: 0 },
      { skuId: 'S2', skc: 'B', available: 21, sales7d: 7 },
    ]);

    expect(aggregateOf(result, 'A').dailySales).toBe(0);
    expect(aggregateOf(result, 'A').sellableDays).toBeNull();
    expect(aggregateOf(result, 'B').dailySales).toBe(1);
    expect(aggregateOf(result, 'B').sellableDays).toBe(21);
  });

  it('SKU ID 的前导零与长 ID 原样保留为字符串（F2-10）', async () => {
    const result = await parse([
      { skuId: '000123456', skc: 'A', outOfStockQty: 1 },
      { skuId: '1234567890123456789', skc: 'B', outOfStockQty: 1 },
    ]);

    expect(result.focusRows.map((row) => row.skuId)).toEqual(['000123456', '1234567890123456789']);
    expect(typeof result.focusRows[0]?.skuId).toBe('string');
  });
});

describe('结构性错误（F2-13，整份拒绝）', () => {
  it('SKU ID 重复（跨分片）整份拒绝', async () => {
    const first = await makeInventoryXlsx([{ skuId: 'DUP-1', skc: 'A' }]);
    const second = await makeInventoryXlsx([{ skuId: 'DUP-1', skc: 'B' }]);
    const result = await parseInventoryBuffers(
      [
        { name: PART_1, buffer: first },
        { name: PART_2, buffer: second },
      ],
      OPTIONS,
    );

    expect(result.report.ok).toBe(false);
    expect(issueCodes(result)).toContain('duplicate_sku');
    expect(result.aggregates).toEqual([]);
    expect(result.skuCount).toBe(0);
  });

  it('同一 SKC 出现在不同店铺时整份拒绝', async () => {
    const buffer = await makeInventoryXlsx([
      { skuId: 'S1', skc: 'A', shop: 'shop-a' },
      { skuId: 'S2', skc: 'A', shop: 'shop-b' },
    ]);
    const result = await parseInventoryBuffers([{ name: PART_1, buffer }], OPTIONS);

    expect(result.report.ok).toBe(false);
    expect(issueCodes(result)).toContain('skc_cross_shop');
    expect(result.focusRows).toEqual([]);
  });

  it('缺列整份拒绝，并指出缺的是哪一列', async () => {
    const headers = INVENTORY_HEADERS.filter((header) => header !== '可用');
    const buffer = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A' }], headers);
    const result = await parseInventoryBuffers([{ name: PART_1, buffer }], OPTIONS);

    expect(result.report.ok).toBe(false);
    const issue = result.report.issues.find((item) => item.code === 'missing_column');
    expect(issue?.field).toBe('available');
  });

  it('数量字段为负整份拒绝，并记录行号与字段', async () => {
    const buffer = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A', available: -1 }]);
    const result = await parseInventoryBuffers([{ name: PART_1, buffer }], OPTIONS);

    expect(result.report.ok).toBe(false);
    const issue = result.report.issues.find((item) => item.code === 'negative_number');
    expect(issue?.field).toBe('available');
    expect(issue?.value).toBe(-1);
    expect(issue?.row).toBe(2);
  });

  it('快照日期晚于今天整份拒绝（F2-06）', async () => {
    const buffer = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A' }]);
    const result = await parseInventoryBuffers([{ name: PART_1, buffer }], {
      today: '2026-12-09',
      salesWindowDays: 7,
    });

    expect(result.report.ok).toBe(false);
    expect(issueCodes(result)).toContain('future_date');
  });
});

describe('字段值缺失（F2-13，不拒绝）', () => {
  it('"--" 与空值只标记数据不全并列出缺失字段', async () => {
    const buffer = await makeInventoryXlsx([
      { skuId: 'S1', skc: 'A', sales1d: '--', rating: '--', cart7d: '', sales7d: 3 },
    ]);
    const result = await parseInventoryBuffers([{ name: PART_1, buffer }], OPTIONS);

    expect(result.report.ok).toBe(true);
    const a = aggregateOf(result, 'A');
    expect(a.dataComplete).toBe(false);
    expect(a.missingFields).toContain('rating');
    expect(a.missingFields).toContain('cart7d');
    expect(a.sales7d).toBe(3);
  });

  it('缺少 SKU ID 的行跳过，但不拒绝整份', async () => {
    const buffer = await makeInventoryXlsx([
      { skuId: '', skc: 'A' },
      { skuId: 'S2', skc: 'B', available: 1 },
    ]);
    const result = await parseInventoryBuffers([{ name: PART_1, buffer }], OPTIONS);

    expect(result.report.ok).toBe(true);
    expect(result.skuCount).toBe(1);
    expect(result.skcCount).toBe(1);
    expect(issueCodes(result)).toContain('missing_required_value');
  });
});

describe('需关注 SKU（F2-17）', () => {
  it('缺货与零库存有销量两类原因都会列出，第三类由补货模块回填', async () => {
    const buffer = await makeInventoryXlsx([
      { skuId: 'S1', skc: 'A', outOfStockQty: 2 },
      { skuId: 'S2', skc: 'B', available: 0, shipped: 0, toBeShipped: 0, sales30d: 5 },
      { skuId: 'S3', skc: 'C', available: 100, sales30d: 0 },
    ]);
    const result = await parseInventoryBuffers([{ name: PART_1, buffer }], OPTIONS);

    const reasons = new Map(result.focusRows.map((row) => [row.skuId, row.reason]));
    expect(reasons.size).toBe(2);
    expect(reasons.get('S1')).toContain('缺货数量 2 > 0');
    expect(reasons.get('S2')).toContain('平台库存为 0');
    expect(reasons.has('S3')).toBe(false);

    const enriched = addRestockFocusReason(result.focusRows, ['A']);
    expect(enriched.find((row) => row.skuId === 'S1')?.reason).toContain(RESTOCK_FOCUS_REASON);
    expect(enriched.find((row) => row.skuId === 'S2')?.reason).not.toContain(RESTOCK_FOCUS_REASON);
  });
});

describe('ZIP 与分片', () => {
  it('分片按文件名排序解析（part-2 在 part-10 之前）', async () => {
    const first = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A' }]);
    const second = await makeInventoryXlsx([{ skuId: 'S2', skc: 'B' }]);
    const part10 = await makeInventoryXlsx([{ skuId: 'S10', skc: 'C' }]);

    const zip = makeZip([
      { name: '库存全量_20261210_100510_part-10.xlsx', data: part10 },
      { name: PART_2, data: second },
      { name: PART_1, data: first },
      { name: '__MACOSX/._part-1.xlsx', data: Buffer.from('junk') },
    ]);
    const zipPath = path.join(directory, '库存全量_20261210_100510.zip');
    await writeFile(zipPath, zip);

    const result = await parseInventoryZip(zipPath, OPTIONS);

    expect(result.report.ok).toBe(true);
    expect(result.snapshotDate).toBe(TODAY);
    expect(result.skuCount).toBe(3);
    expect(result.aggregates.map((item) => item.skc)).toEqual(['A', 'B', 'C']);
  });

  it('快速连续到达的 ZIP 条目不会丢失唤醒信号', async () => {
    const parts = await Promise.all(
      Array.from({ length: 16 }, async (_, index) => ({
        name: `库存全量_20261210_100510_part-${index + 1}.xlsx`,
        data: await makeInventoryXlsx([{ skuId: `SKU-${index + 1}`, skc: `SKC-${index + 1}` }]),
      })),
    );
    const zipPath = path.join(directory, '库存全量_20261210_100510-many-parts.zip');
    await writeFile(zipPath, makeZip(parts));

    const result = await parseInventoryZip(zipPath, OPTIONS);

    expect(result.report.ok).toBe(true);
    expect(result.skuCount).toBe(parts.length);
    expect(result.skcCount).toBe(parts.length);
  });

  it('ZIP 中大于单块的 XLSX 分片可完整读完（Windows 流结束）', async () => {
    const rows = Array.from({ length: 2000 }, (_, index) => ({
      skuId: `SKU-${index}`,
      skc: `SKC-${index}`,
      skuProductName: `测试商品名称-${index}-用于扩大 XLSX 解压流`,
    }));
    const buffer = await makeInventoryXlsx(rows);
    const zipPath = path.join(directory, '库存全量_20261210_100510-large-part.zip');
    await writeFile(zipPath, makeZip([{ name: PART_1, data: buffer }]));

    const result = await parseInventoryZip(zipPath, OPTIONS);

    expect(result.report.ok).toBe(true);
    expect(result.skuCount).toBe(rows.length);
    expect(result.skcCount).toBe(rows.length);
  });

  it('分片名没有日期时回退到 ZIP 文件名', async () => {
    const buffer = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A' }]);
    const zip = makeZip([{ name: 'part-1.xlsx', data: buffer }]);
    const zipPath = path.join(directory, '库存全量_20261107_185010.zip');
    await writeFile(zipPath, zip);

    const result = await parseInventoryZip(zipPath, {
      today: '2026-11-07',
      salesWindowDays: 7,
    });

    expect(result.report.ok).toBe(true);
    expect(result.snapshotDate).toBe('2026-11-07');
  });

  it('空 ZIP、无日期文件名、文件不存在都返回可读错误而不抛出', async () => {
    const emptyZipPath = path.join(directory, 'empty.zip');
    await writeFile(emptyZipPath, makeZip([]));
    const empty = await parseInventoryZip(emptyZipPath, OPTIONS);
    expect(empty.report.ok).toBe(false);
    expect(issueCodes(empty)).toContain('empty_file');

    const buffer = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A' }]);
    const noDateZipPath = path.join(directory, 'no-date.zip');
    await writeFile(noDateZipPath, makeZip([{ name: 'part-1.xlsx', data: buffer }]));
    const noDate = await parseInventoryZip(noDateZipPath, OPTIONS);
    expect(noDate.report.ok).toBe(false);
    expect(issueCodes(noDate)).toContain('bad_date');

    const missing = await parseInventoryZip(path.join(directory, 'nope.zip'), OPTIONS);
    expect(missing.report.ok).toBe(false);
    expect(issueCodes(missing)).toContain('bad_file');
  });

  it('2000 行分片流式处理：解析期间同时保留的行不超过 1 行', async () => {
    const specs = Array.from({ length: 2000 }, (_, index) => ({
      skuId: `SKU-${index}`,
      skc: `SKC-${index % 200}`,
    }));
    const buffer = await makeInventoryXlsx(specs);

    const result = await parseInventoryBuffers([{ name: PART_1, buffer }], OPTIONS);
    const stats = getLastInventoryParseStats();

    expect(result.report.ok).toBe(true);
    expect(result.skuCount).toBe(2000);
    expect(result.skcCount).toBe(200);
    expect(stats?.retainedRowsMax).toBe(1);
    expect(stats?.rowsProcessed).toBe(2000);
  });
});
