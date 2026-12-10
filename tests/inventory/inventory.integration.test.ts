import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  comparePartNames,
  getLastInventoryParseStats,
  parseInventoryBuffers,
} from '../../compute/src/modules/inventory/index.js';

const EXPORT_DIR = 'D:\\店小秘导出';
const PART_PATTERN = /^库存全量_(\d{8}_\d{6})_part-(\d+)\.xlsx$/;

interface SourceCounts {
  skuCount: number;
  skcCount: number;
  platformStock: number;
  sales7d: number;
}

function partFiles(): string[] {
  if (!existsSync(EXPORT_DIR)) {
    return [];
  }
  return readdirSync(EXPORT_DIR).filter((name) => PART_PATTERN.test(name));
}

function latestBatch(files: string[]): string[] {
  const batches = new Map<string, Array<{ name: string; part: number }>>();
  for (const name of files) {
    const match = PART_PATTERN.exec(name);
    if (match === null) {
      continue;
    }
    const [, batch, part] = match;
    if (batch === undefined || part === undefined) {
      continue;
    }
    const list = batches.get(batch) ?? [];
    list.push({ name, part: Number(part) });
    batches.set(batch, list);
  }
  const batchNames = [...batches.keys()].sort();
  const latest = batchNames.at(-1);
  if (latest === undefined) {
    return [];
  }
  const list = batches.get(latest) ?? [];
  return list
    .sort((left, right) => left.part - right.part)
    .map((entry) => entry.name)
    .sort((left, right) => comparePartNames(left, right));
}

/** 独立的 exceljs 流式统计，不经过库存模块的列映射与汇总逻辑。 */
async function countSource(files: string[]): Promise<SourceCounts> {
  const skus = new Set<string>();
  const skcs = new Set<string>();
  let platformStock = 0;
  let sales7d = 0;
  for (const file of files) {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(path.join(EXPORT_DIR, file), {
      worksheets: 'emit',
      sharedStrings: 'cache',
      hyperlinks: 'ignore',
      styles: 'ignore',
    });
    for await (const sheet of reader) {
      let isHeader = true;
      for await (const row of sheet) {
        if (isHeader) {
          isHeader = false;
          continue;
        }
        const values = row.values as unknown[];
        const skuId = values[6];
        if (skuId === null || skuId === undefined || skuId === '') {
          continue;
        }
        skus.add(String(skuId));
        skcs.add(String(values[3] ?? ''));
        platformStock +=
          Number(values[20] ?? 0) + Number(values[33] ?? 0) + Number(values[22] ?? 0);
        sales7d += Number(values[18] ?? 0);
      }
    }
  }
  return { skuCount: skus.size, skcCount: skcs.size, platformStock, sales7d };
}

const files = latestBatch(partFiles());
const dateFromBatch = files[0]?.match(PART_PATTERN)?.[1];
const snapshotDate =
  dateFromBatch === undefined
    ? ''
    : `${dateFromBatch.slice(0, 4)}-${dateFromBatch.slice(4, 6)}-${dateFromBatch.slice(6, 8)}`;

describe.skipIf(files.length === 0)('真实库存批次集成（D:\\店小秘导出）', () => {
  it('最新一批全部 part 解析后 SKU/SKC 数与源文件一致，SKU ID 为字符串', async () => {
    const source = await countSource(files);
    const parts = files.map((name) => ({
      name,
      buffer: readFileSync(path.join(EXPORT_DIR, name)),
    }));
    const result = await parseInventoryBuffers(parts, {
      today: snapshotDate,
      salesWindowDays: 7,
    });

    expect(result.report.ok).toBe(true);
    expect(result.snapshotDate).toBe(snapshotDate);
    expect(result.skuCount).toBe(source.skuCount);
    expect(result.skcCount).toBe(source.skcCount);
    expect(result.aggregates.reduce((sum, item) => sum + item.platformStock, 0)).toBe(
      source.platformStock,
    );
    expect(result.aggregates.reduce((sum, item) => sum + item.sales7d, 0)).toBe(source.sales7d);
    expect(result.aggregates.every((item) => item.skuCount > 0)).toBe(true);
    expect(result.focusRows.every((row) => typeof row.skuId === 'string')).toBe(true);

    const stats = getLastInventoryParseStats();
    expect(stats?.parts).toBe(files.length);
    expect(stats?.rowsProcessed).toBe(source.skuCount);
    expect(stats?.retainedRowsMax).toBeLessThanOrEqual(1);
    expect(stats?.durationMs).toBeLessThan(300_000);
  }, 180_000);
});
