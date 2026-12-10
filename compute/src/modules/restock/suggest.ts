/** 建议补货量（F3-09）：ceil(目标天数 × 日均销量 − 平台库存)，恒非负；日均销量为 0 时不给数量。 */
import { ceilNonNegative } from '../../core/numbers.js';
import type { ProductMasterEntry, RestockParams, SalesBand } from '../../core/types.js';
import { targetDays } from './trigger.js';

export interface SuggestInput {
  dailySales: number;
  platformStock: number;
  band: SalesBand;
  master: ProductMasterEntry | null | undefined;
  params: RestockParams;
}

export function suggestedQuantity(input: SuggestInput): number | null {
  const { dailySales, platformStock, band, master, params } = input;
  if (!Number.isFinite(dailySales) || dailySales <= 0) {
    return null;
  }
  if (!Number.isFinite(platformStock)) {
    return null;
  }
  const demand = targetDays(band, master, params) * dailySales;
  if (!Number.isFinite(demand)) {
    return null;
  }
  return ceilNonNegative(demand - platformStock);
}
