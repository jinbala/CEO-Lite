import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RestockParams, SkcSnapshot } from '../../compute/src/core/types.js';
import {
  marksFor,
  salesBand,
  suggestedQuantity,
  triggerDays,
} from '../../compute/src/modules/restock/index.js';

const PARAMS: RestockParams = (
  JSON.parse(readFileSync(path.join(process.cwd(), 'config/params.default.json'), 'utf8')) as {
    values: RestockParams;
  }
).values;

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
    listedDays: null,
    cart7d: null,
    cartTotal: null,
    snapshotDate: '2026-12-10',
    dataComplete: true,
    missingFields: [],
    ...overrides,
  };
}

describe('销量档位（F3-06）', () => {
  it('按 10 / 7 / 3 分档，边界含等于', () => {
    expect(salesBand(10, PARAMS)).toBe('hot');
    expect(salesBand(9, PARAMS)).toBe('stable');
    expect(salesBand(7, PARAMS)).toBe('stable');
    expect(salesBand(6, PARAMS)).toBe('observe');
    expect(salesBand(3, PARAMS)).toBe('observe');
    expect(salesBand(2, PARAMS)).toBe('slow');
    expect(salesBand(0, PARAMS)).toBe('slow');
  });

  it('阈值全部取自参数，改参数即改档位', () => {
    const params = { ...PARAMS, hotSalesThreshold: 20, stableLowerBound: 15, observeLowerBound: 8 };
    expect(salesBand(20, params)).toBe('hot');
    expect(salesBand(19, params)).toBe('stable');
    expect(salesBand(8, params)).toBe('observe');
    expect(salesBand(7, params)).toBe('slow');
  });

  it('销量不是有限数时按滞销处理', () => {
    expect(salesBand(Number.NaN, PARAMS)).toBe('slow');
    expect(salesBand(Number.POSITIVE_INFINITY, PARAMS)).toBe('slow');
  });
});

describe('触发天数（F3-07）', () => {
  it('统一参数下为 10 + 3 = 13', () => {
    expect(triggerDays(null, PARAMS)).toBe(13);
    expect(triggerDays(undefined, PARAMS)).toBe(13);
  });

  it('单独补货周期优先，非法值回退统一值', () => {
    expect(
      triggerDays({ skc: 'A', safeStock: null, restockCycleDays: 20, stopRestock: false }, PARAMS),
    ).toBe(23);
    expect(
      triggerDays({ skc: 'A', safeStock: null, restockCycleDays: 0, stopRestock: false }, PARAMS),
    ).toBe(13);
    expect(
      triggerDays(
        { skc: 'A', safeStock: null, restockCycleDays: null, stopRestock: false },
        PARAMS,
      ),
    ).toBe(13);
    expect(triggerDays(null, { ...PARAMS, safetyDays: 5 })).toBe(15);
  });
});

describe('建议补货量（F3-09）', () => {
  it('热销目标 17 天、稳定目标 16 天', () => {
    expect(
      suggestedQuantity({
        dailySales: 2,
        platformStock: 10,
        band: 'hot',
        master: null,
        params: PARAMS,
      }),
    ).toBe(24);
    expect(
      suggestedQuantity({
        dailySales: 1,
        platformStock: 5,
        band: 'stable',
        master: null,
        params: PARAMS,
      }),
    ).toBe(11);
  });

  it('观察、滞销档用稳定备货天数（16 天）', () => {
    expect(
      suggestedQuantity({
        dailySales: 2,
        platformStock: 0,
        band: 'observe',
        master: null,
        params: PARAMS,
      }),
    ).toBe(32);
    expect(
      suggestedQuantity({
        dailySales: 2,
        platformStock: 0,
        band: 'slow',
        master: null,
        params: PARAMS,
      }),
    ).toBe(32);
  });

  it('向上取整且不出现负数', () => {
    expect(
      suggestedQuantity({
        dailySales: 1.5,
        platformStock: 0,
        band: 'hot',
        master: null,
        params: PARAMS,
      }),
    ).toBe(26);
    expect(
      suggestedQuantity({
        dailySales: 1,
        platformStock: 100,
        band: 'hot',
        master: null,
        params: PARAMS,
      }),
    ).toBe(0);
  });

  it('日均销量为 0 或非法时不给数量', () => {
    expect(
      suggestedQuantity({
        dailySales: 0,
        platformStock: 3,
        band: 'hot',
        master: null,
        params: PARAMS,
      }),
    ).toBeNull();
    expect(
      suggestedQuantity({
        dailySales: -1,
        platformStock: 3,
        band: 'stable',
        master: null,
        params: PARAMS,
      }),
    ).toBeNull();
  });

  it('目标天数用该 SKC 的单独补货周期', () => {
    const master = { skc: 'A', safeStock: null, restockCycleDays: 20, stopRestock: false };
    expect(
      suggestedQuantity({ dailySales: 2, platformStock: 0, band: 'hot', master, params: PARAMS }),
    ).toBe(54);
  });
});

describe('标记规则（F3-12）', () => {
  it('断货：缺货数量 > 0', () => {
    const stock = snapshot({ skc: 'A', platformStock: 5, sales30d: 5, outOfStockQty: 3 });
    expect(marksFor({ stock, band: 'stable', sellableDays: 20, params: PARAMS })).toContain(
      'outOfStock',
    );
  });

  it('断货：库存为 0 但近 30 天有销量', () => {
    const stock = snapshot({ skc: 'A', platformStock: 0, sales30d: 6 });
    expect(marksFor({ stock, band: 'stable', sellableDays: 0, params: PARAMS })).toEqual([
      'outOfStock',
    ]);
  });

  it('库存为 0 且 30 天零销量不算断货', () => {
    const stock = snapshot({ skc: 'A', platformStock: 0, sales30d: 0 });
    const marks = marksFor({ stock, band: 'stable', sellableDays: 0, params: PARAMS });
    expect(marks).not.toContain('outOfStock');
    expect(marks).not.toContain('overstock');
  });

  it('积压：可售天数超过 45 天，边界 45 不算', () => {
    const at = snapshot({ skc: 'A', platformStock: 10, sales30d: 10, listedDays: 100 });
    expect(marksFor({ stock: at, band: 'hot', sellableDays: 45, params: PARAMS })).not.toContain(
      'overstock',
    );
    expect(marksFor({ stock: at, band: 'hot', sellableDays: 46, params: PARAMS })).toContain(
      'overstock',
    );
  });

  it('积压：近 30 天零销量但仍有库存', () => {
    const stock = snapshot({ skc: 'A', platformStock: 10, sales30d: 0, listedDays: 100 });
    const marks = marksFor({ stock, band: 'stable', sellableDays: 10, params: PARAMS });
    expect(marks).toContain('overstock');
    expect(marks).toContain('stopRestock');
  });

  it('积压：上架不满 14 天的新品豁免', () => {
    const fresh = snapshot({ skc: 'A', platformStock: 10, sales30d: 0, listedDays: 13 });
    expect(
      marksFor({ stock: fresh, band: 'stable', sellableDays: 100, params: PARAMS }),
    ).not.toContain('overstock');
    const mature = snapshot({ skc: 'B', platformStock: 10, sales30d: 0, listedDays: 14 });
    expect(
      marksFor({ stock: mature, band: 'stable', sellableDays: 100, params: PARAMS }),
    ).toContain('overstock');
  });

  it('可能起量：滞销档且 7 日加购 ≥ 5 并 ≥ 累计加购 30%', () => {
    const stock = snapshot({ skc: 'A', platformStock: 3, sales30d: 2, cart7d: 5, cartTotal: 10 });
    expect(marksFor({ stock, band: 'slow', sellableDays: 3, params: PARAMS })).toContain(
      'possibleGrowth',
    );
    const below = snapshot({ skc: 'B', platformStock: 3, sales30d: 2, cart7d: 4, cartTotal: 10 });
    expect(marksFor({ stock: below, band: 'slow', sellableDays: 3, params: PARAMS })).not.toContain(
      'possibleGrowth',
    );
    const lowRatio = snapshot({
      skc: 'C',
      platformStock: 3,
      sales30d: 2,
      cart7d: 5,
      cartTotal: 20,
    });
    expect(
      marksFor({ stock: lowRatio, band: 'slow', sellableDays: 3, params: PARAMS }),
    ).not.toContain('possibleGrowth');
  });

  it('可能起量：只对滞销档', () => {
    const stock = snapshot({ skc: 'A', platformStock: 3, sales30d: 2, cart7d: 50, cartTotal: 100 });
    expect(marksFor({ stock, band: 'stable', sellableDays: 3, params: PARAMS })).not.toContain(
      'possibleGrowth',
    );
    const missing = snapshot({
      skc: 'B',
      platformStock: 3,
      sales30d: 2,
      cart7d: null,
      cartTotal: 100,
    });
    expect(
      marksFor({ stock: missing, band: 'slow', sellableDays: 3, params: PARAMS }),
    ).not.toContain('possibleGrowth');
  });

  it('质量风险：评论数 ≥ 5 且评分 < 4', () => {
    const risky = snapshot({
      skc: 'A',
      platformStock: 10,
      sales30d: 10,
      reviewCount: 5,
      rating: 3.9,
    });
    expect(marksFor({ stock: risky, band: 'hot', sellableDays: 5, params: PARAMS })).toContain(
      'qualityRisk',
    );
    const ratingAtLimit = snapshot({
      skc: 'B',
      platformStock: 10,
      sales30d: 10,
      reviewCount: 5,
      rating: 4,
    });
    expect(
      marksFor({ stock: ratingAtLimit, band: 'hot', sellableDays: 5, params: PARAMS }),
    ).not.toContain('qualityRisk');
    const fewReviews = snapshot({
      skc: 'C',
      platformStock: 10,
      sales30d: 10,
      reviewCount: 4,
      rating: 3,
    });
    expect(
      marksFor({ stock: fewReviews, band: 'hot', sellableDays: 5, params: PARAMS }),
    ).not.toContain('qualityRisk');
    const unknown = snapshot({
      skc: 'D',
      platformStock: 10,
      sales30d: 10,
      reviewCount: null,
      rating: 3,
    });
    expect(
      marksFor({ stock: unknown, band: 'hot', sellableDays: 5, params: PARAMS }),
    ).not.toContain('qualityRisk');
  });

  it('停止补货建议：积压、质量风险、滞销但有库存', () => {
    const overstock = snapshot({ skc: 'A', platformStock: 100, sales30d: 10, listedDays: 100 });
    const overstockMarks = marksFor({
      stock: overstock,
      band: 'stable',
      sellableDays: 60,
      params: PARAMS,
    });
    expect(overstockMarks).toContain('overstock');
    expect(overstockMarks).toContain('stopRestock');

    const slow = snapshot({ skc: 'B', platformStock: 5, sales30d: 5 });
    const slowMarks = marksFor({ stock: slow, band: 'slow', sellableDays: 5, params: PARAMS });
    expect(slowMarks).toContain('slowMoving');
    expect(slowMarks).toContain('stopRestock');

    const slowEmpty = snapshot({ skc: 'C', platformStock: 0, sales30d: 0 });
    const slowEmptyMarks = marksFor({
      stock: slowEmpty,
      band: 'slow',
      sellableDays: null,
      params: PARAMS,
    });
    expect(slowEmptyMarks).toContain('slowMoving');
    expect(slowEmptyMarks).not.toContain('stopRestock');
  });

  it('标记按固定顺序输出，便于测试与展示', () => {
    const stock = snapshot({
      skc: 'A',
      platformStock: 100,
      sales30d: 10,
      listedDays: 100,
      outOfStockQty: 2,
    });
    expect(marksFor({ stock, band: 'stable', sellableDays: 60, params: PARAMS })).toEqual([
      'outOfStock',
      'overstock',
      'stopRestock',
    ]);
  });
});
