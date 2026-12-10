import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RestockParams, SkcSnapshot } from '../../compute/src/core/types.js';
import {
  comparePartNames,
  parseInventoryBuffers,
} from '../../compute/src/modules/inventory/index.js';
import { calculateRestock } from '../../compute/src/modules/restock/index.js';

const EXPORT_DIR = 'D:\\店小秘导出';
const PART_PATTERN = /^库存全量_(\d{8}_\d{6})_part-(\d+)\.xlsx$/;

const PARAMS: RestockParams = (
  JSON.parse(readFileSync(path.join(process.cwd(), 'config/params.default.json'), 'utf8')) as {
    values: RestockParams;
  }
).values;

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
  const latest = [...batches.keys()].sort().at(-1);
  if (latest === undefined) {
    return [];
  }
  return (batches.get(latest) ?? []).map((entry) => entry.name).sort(comparePartNames);
}

const files = latestBatch(partFiles());
const batchDate = /^库存全量_(\d{4})(\d{2})(\d{2})_/.exec(files[0] ?? '');
const snapshotDate = batchDate === null ? '' : `${batchDate[1]}-${batchDate[2]}-${batchDate[3]}`;

describe.skipIf(files.length === 0)('真实库存批次上的补货计算（EP-F3-06）', () => {
  it('最新一批 8,000 级 SKC 的补货计算在 10 秒内完成', async () => {
    const parts = files.map((name) => ({
      name,
      buffer: readFileSync(path.join(EXPORT_DIR, name)),
    }));
    const parsed = await parseInventoryBuffers(parts, {
      today: snapshotDate,
      salesWindowDays: PARAMS.salesWindowDays,
    });
    expect(parsed.report.ok).toBe(true);

    const snapshots: SkcSnapshot[] = parsed.aggregates.map((aggregate) => ({
      ...aggregate,
      snapshotDate: parsed.snapshotDate,
    }));

    const startedAt = performance.now();
    const result = calculateRestock({
      snapshotDate: parsed.snapshotDate,
      today: parsed.snapshotDate,
      items: snapshots,
      master: [],
      params: PARAMS,
    });
    const elapsedMs = performance.now() - startedAt;

    console.info(
      `补货计算：SKC ${snapshots.length}，清单 ${result.allItems.length}，用时 ${elapsedMs.toFixed(1)} ms`,
    );

    expect(result.expired).toBe(false);
    expect(snapshots.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(10_000);
    expect(result.allItems.length).toBeLessThanOrEqual(result.incomplete.length + snapshots.length);

    const skcs = result.allItems.map((entry) => entry.skc);
    expect(new Set(skcs).size).toBe(skcs.length);
    for (const entry of result.allItems) {
      expect(entry.platformStock).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(entry.dailySales * 100) || Number.isFinite(entry.dailySales)).toBe(
        true,
      );
      if (entry.suggestedQty !== null) {
        expect(Number.isInteger(entry.suggestedQty)).toBe(true);
        expect(entry.suggestedQty).toBeGreaterThanOrEqual(0);
      }
      expect(entry.reason.length).toBeGreaterThan(0);
    }
  }, 180_000);
});
