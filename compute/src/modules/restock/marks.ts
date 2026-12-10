/** 标记规则（F3-12）：一条规则一个函数，由 MARK_RULES 注册表按固定顺序串起来（EP-F3-02）。 */
import type { MarkCode, RestockParams, SalesBand, SkcSnapshot } from '../../core/types.js';

export interface MarkContext {
  stock: SkcSnapshot;
  band: SalesBand;
  sellableDays: number | null;
  platformStock: number;
  params: RestockParams;
}

export interface MarkRule {
  code: MarkCode;
  applies: (context: MarkContext, present: ReadonlySet<MarkCode>) => boolean;
}

function isNewProduct(context: MarkContext): boolean {
  const { listedDays } = context.stock;
  return listedDays !== null && listedDays < context.params.newProductExemptDays;
}

/** 断货：缺货数量 > 0，或平台库存为 0 但近 30 天有销量。 */
export function isOutOfStock(context: MarkContext): boolean {
  const { outOfStockQty, sales30d } = context.stock;
  if ((outOfStockQty ?? 0) > 0) {
    return true;
  }
  return context.platformStock === 0 && (sales30d ?? 0) > 0;
}

/** 积压：可售天数超过阈值，或近 30 天零销量但仍有库存；上架不满新品豁免天数的除外。 */
export function isOverstock(context: MarkContext): boolean {
  if (isNewProduct(context)) {
    return false;
  }
  if (context.sellableDays !== null && context.sellableDays > context.params.overstockSellDays) {
    return true;
  }
  return context.stock.sales30d === 0 && context.platformStock > 0;
}

/** 可能起量：滞销档，且 7 日加购 ≥ 阈值并 ≥ 累计加购 × 比例。 */
export function isPossibleGrowth(context: MarkContext): boolean {
  const { cart7d, cartTotal } = context.stock;
  if (context.band !== 'slow' || cart7d === null || cartTotal === null) {
    return false;
  }
  return (
    cart7d >= context.params.growthCart7d && cart7d >= cartTotal * context.params.growthCartRatio
  );
}

/** 质量风险：评论数达到阈值且评分低于阈值。 */
export function isQualityRisk(context: MarkContext): boolean {
  // qualityRiskReviewCountInclusive 在需求里没有定义（默认 false 与 F3-10 的“评论数 ≥ 5”冲突），
  // 这里按 F3-10 固定用“评论数 ≥ 阈值”，见 README 的差异说明。
  const { reviewCount, rating } = context.stock;
  if (reviewCount === null || rating === null) {
    return false;
  }
  return (
    reviewCount >= context.params.qualityRiskReviewCount &&
    rating < context.params.qualityRiskRating
  );
}

export function isSlowMoving(context: MarkContext): boolean {
  return context.band === 'slow';
}

/** 停止补货建议：积压、质量风险，或滞销但仍有库存。 */
export function suggestsStopRestock(context: MarkContext, present: ReadonlySet<MarkCode>): boolean {
  if (present.has('overstock') || present.has('qualityRisk')) {
    return true;
  }
  return context.band === 'slow' && context.platformStock > 0;
}

export const MARK_RULES: readonly MarkRule[] = [
  { code: 'outOfStock', applies: isOutOfStock },
  { code: 'overstock', applies: isOverstock },
  { code: 'possibleGrowth', applies: isPossibleGrowth },
  { code: 'qualityRisk', applies: isQualityRisk },
  { code: 'slowMoving', applies: isSlowMoving },
  { code: 'stopRestock', applies: suggestsStopRestock },
];

export function marksFor(input: {
  stock: SkcSnapshot;
  band: SalesBand;
  sellableDays: number | null;
  params: RestockParams;
}): MarkCode[] {
  const context: MarkContext = {
    stock: input.stock,
    band: input.band,
    sellableDays: input.sellableDays,
    platformStock: input.stock.platformStock,
    params: input.params,
  };
  const present = new Set<MarkCode>();
  for (const rule of MARK_RULES) {
    if (rule.applies(context, present)) {
      present.add(rule.code);
    }
  }
  return MARK_RULES.filter((rule) => present.has(rule.code)).map((rule) => rule.code);
}
