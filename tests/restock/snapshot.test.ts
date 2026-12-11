import { describe, expect, it } from 'vitest';
import type { RestockItem, SalesBand } from '../../compute/src/core/types.js';
import {
  dedupeBySkcDay,
  filterCurrentSnapshot,
  sortRestockItems,
  splitIncomplete,
  type SnapshotRow,
} from '../../compute/src/modules/restock/snapshot.js';

const TODAY = '2026-12-11';

function row(overrides: Partial<SnapshotRow> & { skc: string }): SnapshotRow {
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

function item(overrides: Partial<RestockItem> & { skc: string }): RestockItem {
  return {
    productName: overrides.skc,
    shop: '',
    band: 'hot' as SalesBand,
    platformStock: 10,
    dailySales: 1,
    sellableDays: 10,
    suggestedQty: 5,
    marks: [],
    reason: '',
    ...overrides,
  };
}

describe('filterCurrentSnapshot', () => {
  it('只保留当前快照的行并保持输入顺序', () => {
    const rows = [
      row({ skc: 'A', snapshotId: 'snap-2' }),
      row({ skc: 'B', snapshotId: 'snap-1' }),
      row({ skc: 'C', snapshotId: 'snap-2' }),
    ];
    expect(filterCurrentSnapshot(rows, 'snap-2').map((entry) => entry.skc)).toEqual(['A', 'C']);
  });

  it('没有快照 ID 的行不归属当前快照', () => {
    const rows = [row({ skc: 'A' }), row({ skc: 'B', snapshotId: null })];
    expect(filterCurrentSnapshot(rows, 'snap-2')).toEqual([]);
  });

  it('快照 ID 为空时报错，不返回看起来正常的空清单', () => {
    expect(() => filterCurrentSnapshot([row({ skc: 'A', snapshotId: 'snap-2' })], '  ')).toThrow(
      /快照 ID/,
    );
  });

  it('接受带快照 ID 的库存行，且在过滤后可以继续去重', () => {
    const rows = [
      row({ skc: 'A', snapshotId: 'snap-2' }),
      row({ skc: 'A', snapshotId: 'snap-1' }),
      row({ skc: 'A', snapshotId: 'snap-2' }),
    ];
    expect(dedupeBySkcDay(filterCurrentSnapshot(rows, 'snap-2'))).toHaveLength(1);
  });
});

describe('dedupeBySkcDay', () => {
  it('同一 SKC 同一天只留第一条', () => {
    const rows = [
      row({ skc: 'A', platformStock: 1 }),
      row({ skc: 'A', platformStock: 9 }),
      row({ skc: 'A', snapshotDate: '2026-12-10', platformStock: 5 }),
    ];
    const kept = dedupeBySkcDay(rows);
    expect(kept.map((entry) => [entry.skc, entry.snapshotDate, entry.platformStock])).toEqual([
      ['A', TODAY, 1],
      ['A', '2026-12-10', 5],
    ]);
  });

  it('不同 SKC 同一天各自保留', () => {
    const rows = [row({ skc: 'A' }), row({ skc: 'B' })];
    expect(dedupeBySkcDay(rows).map((entry) => entry.skc)).toEqual(['A', 'B']);
  });

  it('没有快照日期的行按同一天处理', () => {
    const rows = [row({ skc: 'A', snapshotDate: '' }), row({ skc: 'A', snapshotDate: '' })];
    expect(dedupeBySkcDay(rows)).toHaveLength(1);
  });
});

describe('sortRestockItems', () => {
  it('断货在前，其次热销、稳定、观察、滞销', () => {
    const items = [
      item({ skc: 'V-05', band: 'slow' }),
      item({ skc: 'W-04', band: 'observe' }),
      item({ skc: 'X-03', band: 'stable' }),
      item({ skc: 'Y-02', band: 'hot' }),
      item({ skc: 'Z-09', band: 'slow', marks: ['outOfStock'] }),
    ];
    expect(sortRestockItems(items).map((entry) => entry.skc)).toEqual([
      'Z-09',
      'Y-02',
      'X-03',
      'W-04',
      'V-05',
    ]);
  });

  it('同档按 SKC 升序，结果稳定', () => {
    const items = [item({ skc: 'B', band: 'hot' }), item({ skc: 'A', band: 'hot' })];
    expect(sortRestockItems(items).map((entry) => entry.skc)).toEqual(['A', 'B']);
  });

  it('不修改输入数组', () => {
    const items = [item({ skc: 'B', band: 'slow' }), item({ skc: 'A', band: 'hot' })];
    sortRestockItems(items);
    expect(items.map((entry) => entry.skc)).toEqual(['B', 'A']);
  });
});

describe('splitIncomplete', () => {
  it('缺字段或标记不完整的行单独列出，其余保持顺序', () => {
    const rows = [
      row({ skc: 'B' }),
      row({ skc: 'A', dataComplete: false }),
      row({ skc: 'C', missingFields: ['sales7d'] }),
      row({ skc: 'D' }),
    ];
    const split = splitIncomplete(rows);
    expect(split.complete.map((entry) => entry.skc)).toEqual(['B', 'D']);
    expect(split.incomplete.map((entry) => entry.skc)).toEqual(['A', 'C']);
  });

  it('数据完整时全部进入 complete', () => {
    const split = splitIncomplete([row({ skc: 'A' })]);
    expect(split.incomplete).toEqual([]);
    expect(split.complete).toHaveLength(1);
  });

  it('空输入返回两个空数组', () => {
    expect(splitIncomplete([])).toEqual({ complete: [], incomplete: [] });
  });

  it('数据不全的行不当作 0 参与建议', () => {
    const split = splitIncomplete([
      row({ skc: 'A', platformStock: 0, missingFields: ['platformStock'] }),
    ]);
    expect(split.complete).toEqual([]);
    expect(split.incomplete).toHaveLength(1);
  });
});
