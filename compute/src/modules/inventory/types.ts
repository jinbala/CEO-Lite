/** 全量库存模块对外类型（F2-13 ~ F2-18）。 */
import type { InventoryRow, SkcSnapshot, ValidationReport } from '../../core/types.js';

/** 解析后的一个 SKU 行；字段来自 config/file-schemas.json 的 inventory 项。 */
export interface InventorySkuRow extends InventoryRow {}

/** 一个 SKC 的库存汇总（T-02）；快照日期由调用方写入。 */
export interface SkcAggregate {
  skc: string;
  skcCode: string | null;
  productName: string | null;
  shop: string | null;
  platformStock: number;
  sales7d: number;
  sales30d: number;
  dailySales: number;
  sellableDays: number | null;
  outOfStockQty: number;
  platformSuggestedStock: number;
  rating: number | null;
  reviewCount: number | null;
  listedDays: number | null;
  cart7d: number;
  cartTotal: number;
  dataComplete: boolean;
  missingFields: string[];
  skuCount: number;
}

/** 需关注 SKU（T-03）的一行；第三类原因由补货模块回填。 */
export interface FocusSkuRow {
  skuId: string;
  skc: string;
  reason: string;
  available: number | null;
  sales7d: number | null;
  snapshotDate: string;
}

export interface InventoryParseResult {
  snapshotDate: string;
  skuCount: number;
  skcCount: number;
  aggregates: SkcAggregate[];
  focusRows: FocusSkuRow[];
  report: ValidationReport;
}

/** 一次解析的观测数据：对照 EP-F2-05 的耗时与内存目标。 */
export interface InventoryParseStats {
  parts: number;
  rowsProcessed: number;
  /** 解析期间同时保留的数据行数上限（流式实现应恒为 1）。 */
  retainedRowsMax: number;
  skuCount: number;
  skcCount: number;
  durationMs: number;
}

type SkcSnapshotWithoutDate = Omit<SkcSnapshot, 'snapshotDate'>;
type Expect<T extends true> = T;

/** SkcAggregate 必须能直接写成 T-02 的 SkcSnapshot，只差快照日期（F2-14）。 */
export type SkcAggregateMatchesSnapshot = Expect<
  SkcAggregate extends SkcSnapshotWithoutDate ? true : false
>;
