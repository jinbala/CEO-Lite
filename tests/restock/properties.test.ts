import { readFileSync } from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../../compute/src/core/time.js';
import type { RestockItem, RestockParams, SkcSnapshot } from '../../compute/src/core/types.js';
import { calculateRestock, suggestedQuantity } from '../../compute/src/modules/restock/index.js';

const PARAMS: RestockParams = (
  JSON.parse(readFileSync(path.join(process.cwd(), 'config/params.default.json'), 'utf8')) as {
    values: RestockParams;
  }
).values;

const TODAY = '2026-12-10';

function snapshot(overrides: Partial<SkcSnapshot> & { skc: string }): SkcSnapshot {
  return {
    skcCode: null,
    productName: null,
    shop: null,
    platformStock: 0,
    sales7d: 0,
    sales30d: 0,
    dailySales: null,
    sellableDays: null,
    outOfStockQty: 0,
    platformSuggestedStock: 0,
    rating: null,
    reviewCount: null,
    listedDays: 100,
    cart7d: 0,
    cartTotal: 0,
    snapshotDate: TODAY,
    dataComplete: true,
    missingFields: [],
    ...overrides,
  };
}

function run(items: SkcSnapshot[], snapshotDate = TODAY) {
  return calculateRestock({ snapshotDate, today: TODAY, items, master: [], params: PARAMS });
}

const skcArbitrary = fc.record({
  platformStock: fc.integer({ min: 0, max: 500 }),
  sales7d: fc.integer({ min: 0, max: 70 }),
  sales30d: fc.integer({ min: 0, max: 300 }),
  listedDays: fc.integer({ min: 0, max: 120 }),
  cart7d: fc.integer({ min: 0, max: 20 }),
  cartTotal: fc.integer({ min: 0, max: 200 }),
  rating: fc.double({ min: 0, max: 5, noNaN: true }),
  reviewCount: fc.integer({ min: 0, max: 30 }),
  outOfStockQty: fc.integer({ min: 0, max: 50 }),
});

function snapshotsArbitrary(): fc.Arbitrary<SkcSnapshot[]> {
  return fc.array(skcArbitrary, { minLength: 0, maxLength: 25 }).map((rows) =>
    rows.map((row, index) =>
      snapshot({
        skc: `SKC-${index}`,
        platformStock: row.platformStock,
        sales7d: row.sales7d,
        sales30d: row.sales30d,
        listedDays: row.listedDays,
        cart7d: row.cart7d,
        cartTotal: row.cartTotal,
        rating: row.rating,
        reviewCount: row.reviewCount,
        outOfStockQty: row.outOfStockQty,
      }),
    ),
  );
}

function expectNonNegativeQuantity(items: RestockItem[]): void {
  for (const entry of items) {
    if (entry.suggestedQty === null) {
      continue;
    }
    expect(Number.isInteger(entry.suggestedQty)).toBe(true);
    expect(entry.suggestedQty).toBeGreaterThanOrEqual(0);
  }
}

describe('补货属性（INV-06、INV-07、INV-09）', () => {
  it('INV-06：建议量恒为非负整数或 null，日均销量为 0 时必为 null', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 50, noNaN: true }),
        fc.integer({ min: 0, max: 5000 }),
        fc.constantFrom('hot', 'stable', 'observe', 'slow'),
        (dailySales, platformStock, band) => {
          const quantity = suggestedQuantity({
            dailySales,
            platformStock,
            band,
            master: null,
            params: PARAMS,
          });
          if (dailySales === 0) {
            expect(quantity).toBeNull();
            return;
          }
          const target =
            PARAMS.restockCycleDays +
            PARAMS.safetyDays +
            (band === 'hot' ? PARAMS.hotStockDays : PARAMS.stableStockDays);
          expect(quantity).toBe(Math.max(0, Math.ceil(target * dailySales - platformStock)));
        },
      ),
      { numRuns: 200 },
    );
  });

  it('INV-06：清单里的建议量同样满足约束', () => {
    fc.assert(
      fc.property(snapshotsArbitrary(), (items) => {
        expectNonNegativeQuantity(run(items).allItems);
      }),
      { numRuns: 25 },
    );
  });

  it('INV-07：平台库存增大不会让未触发变触发', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 70 }),
        (platformStock, extra, sales7d) => {
          const before = run([snapshot({ skc: 'A', platformStock, sales7d, sales30d: sales7d })]);
          const after = run([
            snapshot({
              skc: 'A',
              platformStock: platformStock + extra,
              sales7d,
              sales30d: sales7d,
            }),
          ]);
          if (before.allItems.length === 0) {
            expect(after.allItems).toHaveLength(0);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('INV-09：过期时输出恰好是过期判定，不含任何条目', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 60 }), (age) => {
        const snapshotDate = addDays(TODAY, -age);
        const result = run(
          [snapshot({ skc: 'H1', platformStock: 0, sales7d: 14, sales30d: 14 })],
          snapshotDate,
        );
        expectNonNegativeQuantity(result.allItems);
        if (age > PARAMS.staleStockDays) {
          expect(result.expired).toBe(true);
          expect(result.snapshotDate).toBe(snapshotDate);
          expect(result.items).toEqual([]);
          expect(result.allItems).toEqual([]);
          expect(result.incomplete).toEqual([]);
        } else {
          expect(result.expired).toBe(false);
        }
      }),
      { numRuns: 40 },
    );
  });

  it('同一 SKC 在清单里最多一次，重复输入不放大结果', () => {
    fc.assert(
      fc.property(snapshotsArbitrary(), (items) => {
        const duplicated = [...items, ...items.map((entry) => ({ ...entry }))];
        const result = run(duplicated);
        const skcs = result.allItems.map((entry) => entry.skc);
        expect(new Set(skcs).size).toBe(skcs.length);
        expect(skcs.length).toBe(run(items).allItems.length);
      }),
      { numRuns: 25 },
    );
  });
});
