/** 单个 SKC 的补货判定（EP-F3-02）：档位 → 触发 → 补货量 → 标记 → 原因。 */
import { round2 } from '../../core/numbers.js';
import type {
  ProductMasterEntry,
  RestockItem,
  RestockParams,
  SkcSnapshot,
} from '../../core/types.js';
import { salesBand } from './band.js';
import { marksFor } from './marks.js';
import { suggestedQuantity } from './suggest.js';
import { safeStockOf, shouldAlert, triggerDays } from './trigger.js';

/** 日均销量 = 7 天销量合计 ÷ params.salesWindowDays（F3-05），不取快照里预计算的值。 */
export function dailySalesOf(stock: SkcSnapshot, params: RestockParams): number {
  const sales7d = stock.sales7d ?? 0;
  return sales7d / params.salesWindowDays;
}

/** 可售天数 = 平台库存 ÷ 日均销量；日均销量为 0 时没有定义（null）。 */
export function sellableDaysOf(platformStock: number, dailySales: number): number | null {
  if (!(dailySales > 0)) {
    return null;
  }
  return platformStock / dailySales;
}

function triggerReason(input: {
  platformStock: number;
  sellableDays: number | null;
  master: ProductMasterEntry | null;
  params: RestockParams;
}): string {
  const safeStock = safeStockOf(input.master);
  if (safeStock !== null) {
    return `平台库存 ${input.platformStock} ≤ 单独安全库存 ${safeStock}`;
  }
  const days = input.sellableDays === null ? '—' : round2(input.sellableDays);
  return `可售天数 ${days} < 触发天数 ${triggerDays(input.master, input.params)}`;
}

function suggestionReason(input: {
  qualityRisk: boolean;
  slow: boolean;
  quantity: number | null;
  dailySales: number;
}): string {
  const blockers: string[] = [];
  if (input.qualityRisk) {
    blockers.push('质量风险');
  }
  if (input.slow) {
    blockers.push('滞销');
  }
  const reasons: string[] = [];
  if (blockers.length > 0) {
    reasons.push(`${blockers.join('、')}，不建议补货`);
  }
  if (input.dailySales === 0) {
    reasons.push('日均销量为 0，如需补货请自行决定数量');
  }
  if (reasons.length > 0) {
    return reasons.join('；');
  }
  return input.quantity === null ? '无建议补货量' : `建议补货 ${input.quantity} 件`;
}

export function evaluateSkc(input: {
  stock: SkcSnapshot;
  master: ProductMasterEntry | null;
  params: RestockParams;
}): RestockItem | null {
  const { stock, master, params } = input;
  const platformStock = stock.platformStock;
  const dailySales = dailySalesOf(stock, params);
  const sellableDays = sellableDaysOf(platformStock, dailySales);
  const band = salesBand(stock.sales7d ?? 0, params);
  if (!shouldAlert({ band, platformStock, sellableDays, master, params })) {
    return null;
  }
  const marks = marksFor({ stock, band, sellableDays, params });
  const qualityRisk = marks.includes('qualityRisk');
  const slow = band === 'slow';
  const quantity =
    qualityRisk || slow
      ? null
      : suggestedQuantity({ dailySales, platformStock, band, master, params });
  const reason = [
    triggerReason({ platformStock, sellableDays, master, params }),
    suggestionReason({ qualityRisk, slow, quantity, dailySales }),
  ].join('；');
  return {
    skc: stock.skc,
    productName: stock.productName ?? '',
    shop: stock.shop ?? '',
    band,
    platformStock,
    dailySales: round2(dailySales),
    sellableDays: sellableDays === null ? null : round2(sellableDays),
    suggestedQty: quantity,
    marks,
    reason,
  };
}
