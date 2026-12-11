/** 快照口径的纯函数（F3-01、F3-13、F3-14、F3-16）：过滤当前快照、按 SKC+日期去重、排序、拆分数据不全。 */
import type { SkcSnapshot } from '../../core/types.js';

/** T-02 的库存行带“快照ID”；计算模块的 SkcSnapshot 不含该字段，过滤时用这个视图。 */
export type SnapshotRow = SkcSnapshot & { snapshotId?: string | null };

export interface SkcDayRow {
  skc: string;
  snapshotDate: string | null;
}

/**
 * 只保留当前快照（F2-14、EP-F3-05）的行，保持输入顺序。
 * 没有快照 ID 的行无法归属当前快照，直接排除；快照 ID 为空时报错，避免静默算出空清单。
 */
export function filterCurrentSnapshot<T extends { snapshotId?: string | null }>(
  rows: T[],
  snapshotId: string,
): T[] {
  const current = String(snapshotId ?? '').trim();
  if (current === '') {
    throw new Error('当前快照 ID 为空，无法过滤库存行');
  }
  return rows.filter((row) => String(row.snapshotId ?? '') === current);
}

/** 同一 SKC 同一天只留第一条（F3-16）；不同日期各留一条。 */
export function dedupeBySkcDay<T extends SkcDayRow>(items: T[]): T[] {
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const item of items) {
    const key = `${item.skc}\u0000${item.snapshotDate ?? ''}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    kept.push(item);
  }
  return kept;
}

/** 消息排序沿用 order.ts（断货 → 热销 → 稳定 → 观察 → 滞销，同档按 SKC），见 F3-14。 */
export { sortRestockItems } from './order.js';

export interface SnapshotSplit<T> {
  complete: T[];
  incomplete: T[];
}

/** 拆分数据不全的行（F3-13）：缺字段或标记为不完整的不参与建议，单独列出。 */
export function splitIncomplete<
  T extends { dataComplete?: boolean; missingFields?: readonly string[] },
>(items: T[]): SnapshotSplit<T> {
  const complete: T[] = [];
  const incomplete: T[] = [];
  for (const item of items) {
    const missing = item.missingFields ?? [];
    if (item.dataComplete === false || missing.length > 0) {
      incomplete.push(item);
    } else {
      complete.push(item);
    }
  }
  return { complete, incomplete };
}
