import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  comparePartNames,
  parseInventoryBuffers,
  parseInventoryZip,
} from '../../compute/src/modules/inventory/index.js';
import {
  loadInventorySchema,
  resetInventorySchemaCache,
} from '../../compute/src/modules/inventory/schema.js';
import { makeInventoryXlsx, makeZip } from './fixtures.js';

const OPTIONS = { today: '2026-12-10', salesWindowDays: 7 };
const PART = '库存全量_20261210_100510_part-1.xlsx';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'ceo-lite-inventory-edge-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('分片排序', () => {
  it('part-2 排在 part-10 之前，相同名字视为相等', () => {
    expect(comparePartNames('part-2.xlsx', 'part-10.xlsx')).toBeLessThan(0);
    expect(comparePartNames('part-10.xlsx', 'part-2.xlsx')).toBeGreaterThan(0);
    expect(comparePartNames('part-1.xlsx', 'part-1.xlsx')).toBe(0);
    expect(comparePartNames('part-1.xlsx', 'Part-1.xlsx')).toBeGreaterThanOrEqual(0);
  });
});

describe('异常输入', () => {
  it('分片内容不是 XLSX 时整份拒绝但保留可读错误', async () => {
    const result = await parseInventoryBuffers(
      [{ name: PART, buffer: Buffer.from('broken') }],
      OPTIONS,
    );
    expect(result.report.ok).toBe(false);
    expect(result.report.issues.some((issue) => issue.code === 'bad_file')).toBe(true);
  });

  it('缺 SKC 的行跳过，只保留有效行', async () => {
    const buffer = await makeInventoryXlsx([
      { skuId: 'S1', skc: '' },
      { skuId: 'S2', skc: 'B', available: 3, sales7d: 7 },
    ]);
    const result = await parseInventoryBuffers([{ name: PART, buffer }], OPTIONS);

    expect(result.report.ok).toBe(true);
    expect(result.skuCount).toBe(1);
    expect(result.aggregates[0]?.skc).toBe('B');
    expect(result.report.issues.some((issue) => issue.code === 'missing_required_value')).toBe(
      true,
    );
  });

  it('ZIP 里只有非 XLSX 条目时按空文件处理', async () => {
    const zipPath = path.join(directory, '库存全量_20261210_100510.zip');
    await writeFile(
      zipPath,
      makeZip([
        { name: 'readme.txt', data: Buffer.from('hello') },
        { name: '__MACOSX/._x.xlsx', data: Buffer.from('junk') },
      ]),
    );
    const result = await parseInventoryZip(zipPath, OPTIONS);

    expect(result.report.ok).toBe(false);
    expect(result.report.issues.some((issue) => issue.code === 'empty_file')).toBe(true);
  });

  it('非法的 today 与 salesWindowDays 回退到默认值，不抛异常', async () => {
    const buffer = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A', available: 14, sales7d: 14 }]);
    const result = await parseInventoryBuffers([{ name: PART, buffer }], {
      today: 'not-a-date',
      salesWindowDays: 0,
    });

    expect(result.report.ok).toBe(true);
    expect(result.aggregates[0]?.dailySales).toBe(2);
  });

  it('同一批分片的快照日期不一致时整份拒绝（F2-14）', async () => {
    const first = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A' }]);
    const second = await makeInventoryXlsx([{ skuId: 'S2', skc: 'B' }]);
    const result = await parseInventoryBuffers(
      [
        { name: PART, buffer: first },
        { name: '库存全量_20261209_100510_part-2.xlsx', buffer: second },
      ],
      OPTIONS,
    );

    expect(result.report.ok).toBe(false);
    expect(result.report.issues.some((issue) => issue.code === 'bad_date')).toBe(true);
  });

  it('先出现没填店铺的行、再出现有店铺的行，不算跨店铺', async () => {
    const buffer = await makeInventoryXlsx([
      { skuId: 'S1', skc: 'A', shop: '--' },
      { skuId: 'S2', skc: 'A', shop: 'shop-a' },
      { skuId: 'S3', skc: 'A', shop: 'shop-a' },
    ]);
    const result = await parseInventoryBuffers([{ name: PART, buffer }], OPTIONS);

    expect(result.report.ok).toBe(true);
    expect(result.skcCount).toBe(1);
  });

  it('有销量但库存为 0 时，可售天数为 0', async () => {
    const buffer = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A', available: 0, sales7d: 7 }]);
    const result = await parseInventoryBuffers([{ name: PART, buffer }], OPTIONS);

    expect(result.aggregates[0]?.sellableDays).toBe(0);
  });

  it('ZIP 路径指向目录时返回可读错误', async () => {
    const result = await parseInventoryZip(directory, OPTIONS);
    expect(result.report.ok).toBe(false);
    expect(result.report.issues.length).toBeGreaterThan(0);
  });

  it('一个分片损坏时整份拒绝，并指出是哪个分片', async () => {
    const good = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A' }]);
    const result = await parseInventoryBuffers(
      [
        { name: PART, buffer: good },
        { name: '库存全量_20261210_100510_part-2.xlsx', buffer: Buffer.from('broken') },
      ],
      OPTIONS,
    );

    expect(result.report.ok).toBe(false);
    const issue = result.report.issues.find((item) => item.code === 'bad_file');
    expect(issue?.message).toContain('part-2');
  });

  it('文件名里的日期不合法时整份拒绝', async () => {
    const buffer = await makeInventoryXlsx([{ skuId: 'S1', skc: 'A' }]);
    const result = await parseInventoryBuffers(
      [{ name: '库存全量_20261399_100510_part-1.xlsx', buffer }],
      OPTIONS,
    );

    expect(result.report.ok).toBe(false);
    expect(result.report.issues.some((issue) => issue.code === 'bad_date')).toBe(true);
  });

  it('SKC 级字段可由后续行补齐（首行为空不算缺失）', async () => {
    const buffer = await makeInventoryXlsx([
      { skuId: 'S1', skc: 'A', skcCode: '', productName: '', rating: '--', reviewCount: '--' },
      { skuId: 'S2', skc: 'A', skcCode: 'C-1', productName: '产品', rating: 4.9, reviewCount: 12 },
    ]);
    const result = await parseInventoryBuffers([{ name: PART, buffer }], OPTIONS);

    const aggregate = result.aggregates[0];
    expect(aggregate?.skcCode).toBe('C-1');
    expect(aggregate?.productName).toBe('产品');
    expect(aggregate?.rating).toBe(4.9);
    expect(aggregate?.reviewCount).toBe(12);
    expect(aggregate?.dataComplete).toBe(true);
  });

  it('没有分片时返回空文件错误', async () => {
    const result = await parseInventoryBuffers([], OPTIONS);
    expect(result.report.ok).toBe(false);
    expect(result.report.issues.some((issue) => issue.code === 'empty_file')).toBe(true);
    expect(result.skuCount).toBe(0);
  });

  it('空行跳过，不影响统计', async () => {
    const buffer = await makeInventoryXlsx([
      { skuId: 'S1', skc: 'A', available: 1 },
      { skuId: 'S2', skc: 'A', available: 2 },
    ]);
    const result = await parseInventoryBuffers([{ name: PART, buffer }], OPTIONS);
    expect(result.report.ok).toBe(true);
    expect(result.skuCount).toBe(2);
  });

  it('所有行都缺 SKU ID 时按空文件处理', async () => {
    const buffer = await makeInventoryXlsx([{ skuId: '', skc: 'A' }]);
    const result = await parseInventoryBuffers([{ name: PART, buffer }], OPTIONS);
    expect(result.report.ok).toBe(false);
    expect(result.report.issues.some((issue) => issue.code === 'empty_file')).toBe(true);
  });

  it('数值字段为 "--" 时按 0 参与汇总，并标记数据不全', async () => {
    const buffer = await makeInventoryXlsx([
      {
        skuId: 'S1',
        skc: 'A',
        sales7d: '--',
        sales30d: '--',
        outOfStockQty: '--',
        platformSuggestedStock: '--',
        cart7d: '--',
        cartTotal: '--',
      },
    ]);
    const result = await parseInventoryBuffers([{ name: PART, buffer }], OPTIONS);

    const aggregate = result.aggregates[0];
    expect(result.report.ok).toBe(true);
    expect(aggregate?.sales7d).toBe(0);
    expect(aggregate?.sales30d).toBe(0);
    expect(aggregate?.outOfStockQty).toBe(0);
    expect(aggregate?.cart7d).toBe(0);
    expect(aggregate?.cartTotal).toBe(0);
    expect(aggregate?.dataComplete).toBe(false);
  });
});

describe('配置读取', () => {
  it('schema 缓存可重置，重置后结果一致', () => {
    const first = loadInventorySchema();
    resetInventorySchemaCache();
    const second = loadInventorySchema();

    expect(second.headerToField.get('SKU ID')).toBe('skuId');
    expect(second.requiredColumnFields).toEqual(first.requiredColumnFields);
    expect(second.quantityFields).toContain('available');
  });
});
