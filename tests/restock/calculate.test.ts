import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  MarkCode,
  ProductMasterEntry,
  RestockItem,
  RestockParams,
  SalesBand,
  SkcSnapshot,
} from '../../compute/src/core/types.js';
import {
  calculateRestock,
  orderForMessage,
  paramsFromRows,
} from '../../compute/src/modules/restock/index.js';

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
    listedDays: null,
    cart7d: null,
    cartTotal: null,
    snapshotDate: TODAY,
    dataComplete: true,
    missingFields: [],
    ...overrides,
  };
}

function run(items: SkcSnapshot[], master: ProductMasterEntry[] = []) {
  return calculateRestock({ snapshotDate: TODAY, today: TODAY, items, master, params: PARAMS });
}

function masterEntry(overrides: Partial<ProductMasterEntry> & { skc: string }): ProductMasterEntry {
  return { safeStock: null, restockCycleDays: null, stopRestock: false, ...overrides };
}

function item(skc: string, band: SalesBand, marks: MarkCode[] = []): RestockItem {
  return {
    skc,
    productName: skc,
    shop: '',
    band,
    platformStock: 0,
    dailySales: 1,
    sellableDays: 0,
    suggestedQty: 1,
    marks,
    reason: '',
  };
}

describe('补货清单（F3-02 ~ F3-13）', () => {
  it('热销低于补货线：出现并给出建议量', () => {
    const result = run([
      snapshot({
        skc: 'H1',
        productName: '帽子',
        shop: '店1',
        platformStock: 10,
        sales7d: 14,
        sales30d: 14,
        listedDays: 100,
      }),
    ]);
    expect(result.expired).toBe(false);
    expect(result.allItems).toHaveLength(1);
    const entry = result.allItems[0];
    expect(entry?.band).toBe('hot');
    expect(entry?.dailySales).toBe(2);
    expect(entry?.sellableDays).toBe(5);
    expect(entry?.suggestedQty).toBe(24);
    expect(entry?.reason).toContain('建议补货 24 件');
  });

  it('稳定档用 16 天目标（10 + 3 + 3）', () => {
    const result = run([snapshot({ skc: 'S1', platformStock: 5, sales7d: 7, sales30d: 7 })]);
    const entry = result.allItems[0];
    expect(entry?.band).toBe('stable');
    expect(entry?.suggestedQty).toBe(11);
  });

  it('高于补货线不提醒', () => {
    const result = run([snapshot({ skc: 'H1', platformStock: 100, sales7d: 14, sales30d: 14 })]);
    expect(result.allItems).toEqual([]);
    expect(result.items).toEqual([]);
  });

  it('观察、滞销档（无单独安全库存）不提醒', () => {
    const result = run([
      snapshot({ skc: 'O1', platformStock: 1, sales7d: 5, sales30d: 5 }),
      snapshot({ skc: 'S2', platformStock: 0, sales7d: 2, sales30d: 2 }),
    ]);
    expect(result.allItems).toEqual([]);
  });

  it('单独安全库存触发：不受档位限制，附滞销标记且不给数量', () => {
    const result = run(
      [snapshot({ skc: 'L1', platformStock: 15, sales7d: 2, sales30d: 2, listedDays: 100 })],
      [masterEntry({ skc: 'L1', safeStock: 20 })],
    );
    const entry = result.allItems[0];
    expect(entry?.band).toBe('slow');
    expect(entry?.suggestedQty).toBeNull();
    expect(entry?.marks).toContain('slowMoving');
    expect(entry?.marks).toContain('stopRestock');
    expect(entry?.reason).toContain('单独安全库存 20');
    expect(entry?.reason).toContain('滞销，不建议补货');
  });

  it('单独安全库存边界：库存等于安全库存触发，多一件不触发', () => {
    const at = run(
      [snapshot({ skc: 'L1', platformStock: 5, sales7d: 2, sales30d: 2 })],
      [masterEntry({ skc: 'L1', safeStock: 5 })],
    );
    expect(at.allItems).toHaveLength(1);
    const above = run(
      [snapshot({ skc: 'L1', platformStock: 6, sales7d: 2, sales30d: 2 })],
      [masterEntry({ skc: 'L1', safeStock: 5 })],
    );
    expect(above.allItems).toEqual([]);
  });

  it('零日均销量留空并提示自行决定，与算出的 0 件区分（F3-09、INV-06）', () => {
    const result = run(
      [
        snapshot({ skc: 'no-sales', platformStock: 0, sales7d: 0 }),
        snapshot({ skc: 'zero-qty', platformStock: 17, sales7d: 7, sales30d: 7 }),
      ],
      [
        masterEntry({ skc: 'no-sales', safeStock: 0 }),
        masterEntry({ skc: 'zero-qty', safeStock: 17 }),
      ],
    );
    const noSales = result.items.find((entry) => entry.skc === 'no-sales');
    expect(noSales?.sellableDays).toBeNull();
    expect(noSales?.suggestedQty).toBeNull();
    expect(noSales?.marks).toContain('slowMoving');
    expect(noSales?.reason).toContain('滞销，不建议补货');
    expect(noSales?.reason).toContain('日均销量为 0，如需补货请自行决定数量');

    const zeroQty = result.items.find((entry) => entry.skc === 'zero-qty');
    expect(zeroQty?.suggestedQty).toBe(0);
    expect(zeroQty?.reason).toContain('建议补货 0 件');
  });

  it('停止补货的主数据不提醒，也不进数据不全清单', () => {
    const result = run(
      [snapshot({ skc: 'H1', platformStock: 1, sales7d: 14, sales30d: 14 })],
      [masterEntry({ skc: 'H1', stopRestock: true })],
    );
    expect(result.allItems).toEqual([]);
    expect(result.incomplete).toEqual([]);
  });

  it('质量风险不建议补货：仍列出，但没有数量', () => {
    const result = run([
      snapshot({
        skc: 'H1',
        platformStock: 10,
        sales7d: 14,
        sales30d: 14,
        reviewCount: 5,
        rating: 3.9,
      }),
    ]);
    const entry = result.allItems[0];
    expect(entry?.suggestedQty).toBeNull();
    expect(entry?.marks).toContain('qualityRisk');
    expect(entry?.marks).toContain('stopRestock');
    expect(entry?.reason).toContain('质量风险，不建议补货');
  });

  it('数据不全的 SKC 不进清单，进数据不全清单（F3-13）', () => {
    const result = run([
      snapshot({
        skc: 'X1',
        platformStock: 1,
        sales7d: 14,
        dataComplete: false,
        missingFields: ['rating'],
      }),
      snapshot({ skc: 'X2', platformStock: 1, sales7d: null }),
    ]);
    expect(result.allItems).toEqual([]);
    expect(result.incomplete).toEqual([
      { skc: 'X1', productName: '', missingFields: ['rating'] },
      { skc: 'X2', productName: '', missingFields: ['sales7d'] },
    ]);
  });

  it('同一 SKC 只出现一次', () => {
    const duplicated = [
      snapshot({ skc: 'H1', platformStock: 10, sales7d: 14, sales30d: 14 }),
      snapshot({ skc: 'H1', platformStock: 1, sales7d: 14, sales30d: 14 }),
    ];
    const result = run(duplicated);
    expect(result.allItems).toHaveLength(1);
    expect(result.incomplete).toEqual([]);
  });

  it('快照距今超过 7 天：只输出过期判定（INV-09）', () => {
    const expired = calculateRestock({
      snapshotDate: '2026-12-02',
      today: TODAY,
      items: [snapshot({ skc: 'H1', platformStock: 1, sales7d: 14, sales30d: 14 })],
      master: [],
      params: PARAMS,
    });
    expect(expired.expired).toBe(true);
    expect(expired.snapshotDate).toBe('2026-12-02');
    expect(expired.items).toEqual([]);
    expect(expired.allItems).toEqual([]);
    expect(expired.incomplete).toEqual([]);

    const fresh = calculateRestock({
      snapshotDate: '2026-12-03',
      today: TODAY,
      items: [snapshot({ skc: 'H1', platformStock: 1, sales7d: 14, sales30d: 14 })],
      master: [],
      params: PARAMS,
    });
    expect(fresh.expired).toBe(false);
    expect(fresh.allItems).toHaveLength(1);
  });

  it('日期非法时拒绝计算', () => {
    expect(() =>
      calculateRestock({
        snapshotDate: '2026-13-01',
        today: TODAY,
        items: [],
        master: [],
        params: PARAMS,
      }),
    ).toThrow();
  });

  it('消息只列前 20 条，完整清单保留在 allItems（F3-14）', () => {
    const items = Array.from({ length: 25 }, (_, index) =>
      snapshot({
        skc: `H${String(index).padStart(2, '0')}`,
        platformStock: 10,
        sales7d: 14,
        sales30d: 14,
      }),
    );
    items.push(snapshot({ skc: 'Z0', platformStock: 0, sales7d: 7, sales30d: 5 }));
    const result = run(items);
    expect(result.allItems).toHaveLength(26);
    expect(result.items).toHaveLength(PARAMS.maxMessageItems);
    expect(result.allItems[0]?.skc).toBe('Z0');
    expect(result.allItems[1]?.skc).toBe('H00');
  });

  it('输入顺序不影响结果排序', () => {
    const items = [
      snapshot({ skc: 'A', platformStock: 1, sales7d: 14, sales30d: 14 }),
      snapshot({ skc: 'B', platformStock: 1, sales7d: 7, sales30d: 7 }),
      snapshot({ skc: 'C', platformStock: 0, sales7d: 7, sales30d: 7 }),
    ];
    const forward = run(items).allItems.map((entry) => entry.skc);
    const backward = run([...items].reverse()).allItems.map((entry) => entry.skc);
    expect(forward).toEqual(['C', 'A', 'B']);
    expect(backward).toEqual(forward);
  });
});

describe('旧版 calculateRestock 同批输入对照（F3-18、AC-F3-6）', () => {
  const cases = [
    ['hot', 14, 10],
    ['hot-rounded', 10, 1],
    ['hot-at-limit', 14, 26],
    ['stable', 7, 5],
    ['stable-at-limit', 7, 13],
    ['out-of-stock', 7, 0],
    ['observe-with-shortage', 6, 0],
    ['slow', 2, 0, 0],
    ['quality-risk', 14, 10, 14, 3.9, 5],
    ['zero-rating', 14, 10, 14, 0, 5],
  ] as const;

  // 旧版实际输出，只保留用于比对的字段（来源见模块 README）。未入选的 SKC 不在基线中。
  const legacy = {
    hot: ['hot', 2, 10, 5, 24, []],
    'hot-rounded': ['hot', 1.4285714285714286, 1, 0.7, 24, []],
    stable: ['steady', 1, 5, 5, 11, []],
    'out-of-stock': ['steady', 1, 0, 0, 16, ['out-of-stock']],
    'observe-with-shortage': ['watch', 0.8571428571428571, 0, 0, 0, ['out-of-stock']],
    'quality-risk': ['hot', 2, 10, 5, 0, ['quality-risk']],
    'zero-rating': ['hot', 2, 10, 5, 24, []],
  } as const;

  const result = run(
    cases.map(([skc, sales7d, platformStock, sales30d = sales7d, rating = 4.5, reviewCount = 20]) =>
      snapshot({
        skc,
        productName: skc,
        sales7d,
        platformStock,
        sales30d,
        rating,
        reviewCount,
        listedDays: 100,
        cart7d: 0,
        cartTotal: 0,
      }),
    ),
  );

  it('清单成员与旧版一致，唯一例外是 F3-07 不提醒仅有断货标记的观察档', () => {
    expect(result.expired).toBe(false);
    expect(result.incomplete).toEqual([]);
    expect(result.allItems.map((entry) => entry.skc).sort()).toEqual(
      Object.keys(legacy)
        .filter((skc) => skc !== 'observe-with-shortage')
        .sort(),
    );
  });

  it.each([
    'hot',
    'hot-rounded',
    'stable',
    'out-of-stock',
  ] as const)('%s：共享档位、销量、库存、可售天数、建议量和标记一致', (skc) => {
    const [tier, daily, stock, cover, suggested, flags] = legacy[skc];
    expect(result.allItems.find((entry) => entry.skc === skc)).toMatchObject({
      band: tier === 'steady' ? 'stable' : tier,
      dailySales: Number(daily.toFixed(2)),
      platformStock: stock,
      sellableDays: Number(cover.toFixed(2)),
      suggestedQty: suggested,
      marks: flags.map(() => 'outOfStock'),
    });
  });

  it.each([
    'quality-risk',
    'zero-rating',
  ] as const)('%s：F3-10 质量风险输出 null（非旧版数值）及停止补货标记', (skc) => {
    const [band, dailySales, platformStock, sellableDays] = legacy[skc];
    expect(result.allItems.find((entry) => entry.skc === skc)).toMatchObject({
      band,
      dailySales,
      platformStock,
      sellableDays,
      suggestedQty: null,
      marks: ['qualityRisk', 'stopRestock'],
    });
  });
});

describe('消息排序（F3-14）', () => {
  it('断货 → 热销 → 稳定，按条数截断且不改入参', () => {
    const list = [item('S', 'stable'), item('H', 'hot'), item('O', 'observe', ['outOfStock'])];
    expect(orderForMessage(list, 3).map((entry) => entry.skc)).toEqual(['O', 'H', 'S']);
    expect(orderForMessage(list, 2)).toHaveLength(2);
    expect(orderForMessage(list, 0)).toEqual([]);
    expect(orderForMessage(list, Number.POSITIVE_INFINITY)).toHaveLength(3);
    expect(list.map((entry) => entry.skc)).toEqual(['S', 'H', 'O']);
  });
});

describe('T-11 参数行（F3-19、INV-17）', () => {
  it('中文参数名与英文键都能覆盖，未知参数忽略', () => {
    const updated = paramsFromRows(
      [
        { name: '补货周期', value: '20' },
        { name: 'hotSalesThreshold', value: '12' },
        { name: '不存在的参数', value: '1' },
      ],
      PARAMS,
    );
    expect(updated.restockCycleDays).toBe(20);
    expect(updated.hotSalesThreshold).toBe(12);
    expect(updated.salesWindowDays).toBe(PARAMS.salesWindowDays);
    expect(PARAMS.restockCycleDays).toBe(10);
  });

  it('值非法时用缺省值', () => {
    const updated = paramsFromRows(
      [
        { name: '安全天数', value: 'abc' },
        { name: '消息最多列出条数', value: '10.5' },
        { name: '补货任务截止时刻', value: '25:00' },
        { name: '库存过期天数', value: '--' },
      ],
      PARAMS,
    );
    expect(updated.safetyDays).toBe(PARAMS.safetyDays);
    expect(updated.maxMessageItems).toBe(PARAMS.maxMessageItems);
    expect(updated.restockTaskDeadline).toBe(PARAMS.restockTaskDeadline);
    expect(updated.staleStockDays).toBe(PARAMS.staleStockDays);
  });

  it('比例支持百分比写法，截止时刻与布尔开关可覆盖', () => {
    const updated = paramsFromRows(
      [
        { name: '可能起量占累计加购比例', value: '30%' },
        { name: '补货任务截止时刻', value: '9:05' },
        { name: 'qualityRiskReviewCountInclusive', value: '是' },
      ],
      PARAMS,
    );
    expect(updated.growthCartRatio).toBeCloseTo(0.3, 10);
    expect(updated.restockTaskDeadline).toBe('09:05');
    expect(updated.qualityRiskReviewCountInclusive).toBe(true);
  });
});
