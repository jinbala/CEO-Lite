/** 触发天数与目标天数（F3-07、F3-09）：补货周期用该 SKC 的单独值，没填用统一值。 */
import type { ProductMasterEntry, RestockParams, SalesBand } from '../../core/types.js';

/** 单独安全库存；没填或非法时返回 null（按没有单独安全库存处理）。 */
export function safeStockOf(master: ProductMasterEntry | null | undefined): number | null {
  const value = master?.safeStock;
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

export function restockCycleOf(
  master: ProductMasterEntry | null | undefined,
  params: RestockParams,
): number {
  const value = master?.restockCycleDays;
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return params.restockCycleDays;
  }
  return value;
}

export function triggerDays(
  master: ProductMasterEntry | null | undefined,
  params: RestockParams,
): number {
  return restockCycleOf(master, params) + params.safetyDays;
}

/** 备货天数：热销用热销备货天数，其它档位（含单独安全库存的低销量 SKC）用稳定备货天数。 */
export function stockDaysForBand(band: SalesBand, params: RestockParams): number {
  return band === 'hot' ? params.hotStockDays : params.stableStockDays;
}

export function targetDays(
  band: SalesBand,
  master: ProductMasterEntry | null | undefined,
  params: RestockParams,
): number {
  return triggerDays(master, params) + stockDaysForBand(band, params);
}

export interface AlertInput {
  band: SalesBand;
  platformStock: number;
  sellableDays: number | null;
  master: ProductMasterEntry | null | undefined;
  params: RestockParams;
}

/** 是否提醒（F3-07、F3-08）：有单独安全库存看库存，没有则只看热销/稳定档的可售天数。 */
export function shouldAlert(input: AlertInput): boolean {
  const safeStock = safeStockOf(input.master);
  if (safeStock !== null) {
    return input.platformStock <= safeStock;
  }
  if (input.band !== 'hot' && input.band !== 'stable') {
    return false;
  }
  return (
    input.sellableDays !== null && input.sellableDays < triggerDays(input.master, input.params)
  );
}
