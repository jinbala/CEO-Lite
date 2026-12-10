/** 销量档位（F3-06）：阈值全部来自 T-11，按 7 天销量合计分档。 */
import type { RestockParams, SalesBand } from '../../core/types.js';

export function salesBand(sales7d: number, params: RestockParams): SalesBand {
  if (!Number.isFinite(sales7d)) {
    return 'slow';
  }
  if (sales7d >= params.hotSalesThreshold) {
    return 'hot';
  }
  if (sales7d >= params.stableLowerBound) {
    return 'stable';
  }
  if (sales7d >= params.observeLowerBound) {
    return 'observe';
  }
  return 'slow';
}
