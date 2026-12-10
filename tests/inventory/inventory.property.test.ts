import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type InventoryParseResult,
  parseInventoryBuffers,
} from '../../compute/src/modules/inventory/index.js';
import { type InventoryRowSpec, makeInventoryXlsx } from './fixtures.js';

const OPTIONS = { today: '2026-12-10', salesWindowDays: 7 };
const PART = '库存全量_20261210_100510_part-1.xlsx';

/** 生成的每一行都带满汇总需要的数值字段。 */
interface GeneratedRow extends InventoryRowSpec {
  available: number;
  shipped: number;
  toBeShipped: number;
  sales7d: number;
}

/** 生成互不重复的 SKU，SKC 取值范围很小以便出现同 SKC 多 SKU 的情况。 */
function rowsArbitrary(): fc.Arbitrary<GeneratedRow[]> {
  return fc
    .array(
      fc.record({
        skc: fc.constantFrom('A', 'B', 'C', 'D'),
        available: fc.integer({ min: 0, max: 500 }),
        shipped: fc.integer({ min: 0, max: 200 }),
        toBeShipped: fc.integer({ min: 0, max: 200 }),
        sales7d: fc.integer({ min: 0, max: 70 }),
        sales30d: fc.integer({ min: 0, max: 300 }),
      }),
      { minLength: 1, maxLength: 12 },
    )
    .chain((partials) => {
      const withIds = partials.map((row, index) => ({ ...row, skuId: `SKU-${index}` }));
      // 同一 SKC 不能跨店铺；夹具默认店铺一致，这里只要保证 SKU 不重复。
      return fc.constant(withIds);
    });
}

async function parseRows(rows: InventoryRowSpec[]): Promise<InventoryParseResult> {
  const buffer = await makeInventoryXlsx(rows);
  return parseInventoryBuffers([{ name: PART, buffer }], OPTIONS);
}

describe('库存汇总属性（INV-04）', () => {
  it('SKC 平台库存与 7 天销量等于其下 SKU 之和，SKC 数等于去重数', async () => {
    await fc.assert(
      fc.asyncProperty(rowsArbitrary(), async (rows) => {
        const result = await parseRows(rows);
        expect(result.report.ok).toBe(true);

        const expectedStock = rows.reduce(
          (sum, row) => sum + row.available + row.shipped + row.toBeShipped,
          0,
        );
        const expectedSales = rows.reduce((sum, row) => sum + row.sales7d, 0);
        const sumStock = result.aggregates.reduce((sum, item) => sum + item.platformStock, 0);
        const sumSales = result.aggregates.reduce((sum, item) => sum + item.sales7d, 0);

        expect(sumStock).toBe(expectedStock);
        expect(sumSales).toBe(expectedSales);
        expect(result.skcCount).toBe(new Set(rows.map((row) => row.skc)).size);
        expect(result.skuCount).toBe(rows.length);
      }),
      { numRuns: 15 },
    );
  });

  it('单个 SKU 的 SKC：平台库存恒等于 可用 + 已发货 + 待发货', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        async (available, shipped, toBeShipped) => {
          const result = await parseRows([
            { skuId: 'ONLY-1', skc: 'A', available, shipped, toBeShipped },
          ]);
          expect(result.aggregates[0]?.platformStock).toBe(available + shipped + toBeShipped);
        },
      ),
      { numRuns: 15 },
    );
  });

  it('可售天数恒为非负或空，且与 库存 ÷ 未取整日均 一致', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 700 }),
        async (available, sales7d) => {
          const result = await parseRows([{ skuId: 'ONLY-2', skc: 'A', available, sales7d }]);
          const aggregate = result.aggregates[0];
          if (aggregate === undefined) {
            throw new Error('缺少 SKC 汇总');
          }
          const expectedDaily = Math.round((sales7d / 7 + Number.EPSILON) * 100) / 100;
          expect(aggregate.dailySales).toBe(expectedDaily);
          if (sales7d === 0) {
            expect(aggregate.sellableDays).toBeNull();
          } else {
            // 汇总口径：可售天数 = 平台库存 ÷ 日均销量（日均用未取整的周销/7），保留两位小数。
            const ratio = available / (sales7d / 7);
            const expected = Math.round((ratio + Number.EPSILON) * 100) / 100;
            expect(aggregate.sellableDays).toBe(expected);
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});
