/** 清单排序（F3-14）：断货在前，其次热销、稳定、观察、滞销，同档按 SKC 排，结果稳定可测。 */
import type { RestockItem, SalesBand } from '../../core/types.js';

const BAND_RANK: Record<SalesBand, number> = { hot: 0, stable: 1, observe: 2, slow: 3 };

export function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

export function compareRestockItems(left: RestockItem, right: RestockItem): number {
  const leftOut = left.marks.includes('outOfStock') ? 0 : 1;
  const rightOut = right.marks.includes('outOfStock') ? 0 : 1;
  if (leftOut !== rightOut) {
    return leftOut - rightOut;
  }
  const byBand = BAND_RANK[left.band] - BAND_RANK[right.band];
  if (byBand !== 0) {
    return byBand;
  }
  return compareText(left.skc, right.skc);
}

export function sortRestockItems(items: RestockItem[]): RestockItem[] {
  return [...items].sort(compareRestockItems);
}

/** 消息里列前 maxItems 条；maxItems 非法（NaN/Infinity）时全部列出。 */
export function orderForMessage(items: RestockItem[], maxItems: number): RestockItem[] {
  const limit = Number.isFinite(maxItems) ? Math.max(0, Math.trunc(maxItems)) : items.length;
  return sortRestockItems(items).slice(0, limit);
}
