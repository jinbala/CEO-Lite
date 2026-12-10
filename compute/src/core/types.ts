/** 领域模型与跨模块共享类型。列名到这些字段的映射只写在 config/file-schemas.json（E-06）。 */

export type FieldValue = string | number | boolean | null;

/** 解析后的通用行：字段名来自配置，值已按类型转换（缺失为 null）。 */
export type ParsedRow = Record<string, FieldValue>;

export interface ShopDailyRow extends ParsedRow {
  date: string;
  customers: number | null;
  orders: number | null;
  grossAmount: number | null;
  paidAmount: number | null;
  paidOrders: number | null;
  paidCustomers: number | null;
  refundAmount: number | null;
  refundOrders: number | null;
  refundCustomers: number | null;
  avgOrderValue: number | null;
}

export interface PlatformProfitRow extends ParsedRow {
  accountingDate: string;
  profit: number | null;
  profitRate: number | null;
}

export interface SalesStatsRow extends ParsedRow {
  skuId: string;
  paidUnits: number | null;
  windowStart: string;
  windowEnd: string;
}

export interface InventoryRow extends ParsedRow {
  skuId: string;
  skc: string;
  productName: string | null;
  skcCode: string | null;
  shop: string | null;
  sales1d: number | null;
  sales7d: number | null;
  sales30d: number | null;
  available: number | null;
  shipped: number | null;
  toBeShipped: number | null;
  toBeReviewed: number | null;
  outOfStockQty: number | null;
  platformSuggestedStock: number | null;
  listedDays: number | null;
  rating: number | null;
  reviewCount: number | null;
  cart7d: number | null;
  cartTotal: number | null;
}

/** 校验问题：codes 见 compute/src/core/issue-codes.ts。 */
export interface ValidationIssue {
  code: string;
  message: string;
  row?: number;
  field?: string;
  value?: string | number | boolean | null;
}

export interface ValidationReport {
  ok: boolean;
  issues: ValidationIssue[];
}

export type SalesBand = 'hot' | 'stable' | 'observe' | 'slow';

export type MarkCode =
  | 'outOfStock'
  | 'overstock'
  | 'possibleGrowth'
  | 'stopRestock'
  | 'qualityRisk'
  | 'slowMoving';

/** 补货计算需要的全部参数（T-11，缺省值在 config/params.default.json）。 */
export interface RestockParams {
  salesWindowDays: number;
  restockCycleDays: number;
  safetyDays: number;
  hotSalesThreshold: number;
  stableLowerBound: number;
  observeLowerBound: number;
  hotStockDays: number;
  stableStockDays: number;
  qualityRiskReviewCount: number;
  qualityRiskRating: number;
  qualityRiskReviewCountInclusive: boolean;
  overstockSellDays: number;
  newProductExemptDays: number;
  growthCart7d: number;
  growthCartRatio: number;
  staleStockDays: number;
  maxMessageItems: number;
  restockTaskDeadline: string;
}

/** 一个 SKC 的库存快照行（T-02）。 */
export interface SkcSnapshot {
  skc: string;
  skcCode: string | null;
  productName: string | null;
  shop: string | null;
  platformStock: number;
  sales7d: number | null;
  sales30d: number | null;
  dailySales: number | null;
  sellableDays: number | null;
  outOfStockQty: number | null;
  platformSuggestedStock: number | null;
  rating: number | null;
  reviewCount: number | null;
  listedDays: number | null;
  cart7d: number | null;
  cartTotal: number | null;
  snapshotDate: string;
  dataComplete: boolean;
  missingFields: string[];
}

/** 商品主数据（T-01）中补货会用到的字段。 */
export interface ProductMasterEntry {
  skc: string;
  safeStock: number | null;
  restockCycleDays: number | null;
  stopRestock: boolean;
}

export interface RestockItem {
  skc: string;
  productName: string;
  shop: string;
  band: SalesBand;
  platformStock: number;
  dailySales: number;
  sellableDays: number | null;
  suggestedQty: number | null;
  marks: MarkCode[];
  reason: string;
}

export interface IncompleteSkc {
  skc: string;
  productName: string;
  missingFields: string[];
}

export interface RestockResult {
  expired: boolean;
  snapshotDate: string | null;
  items: RestockItem[];
  incomplete: IncompleteSkc[];
  /** 与 items 同长的完整清单，用于表格视图；items 只是消息里要列出的前 N 条。 */
  allItems: RestockItem[];
}

/** 模型用量一次调用的记账输入（X-05）。 */
export interface ModelUsage {
  promptCacheHitTokens: number;
  promptCacheMissTokens: number;
  outputTokens: number;
}

export interface ModelPricing {
  hitInputPerMillion: number;
  missInputPerMillion: number;
  outputPerMillion: number;
  offPeakMultiplier: number;
  peakWindows: Array<{ start: string; end: string }>;
}

export interface UsageDecision {
  cost: number;
  dailyCount: number;
  monthlyCost: number;
  allowed: boolean;
  reason: 'ok' | 'dailyLimit' | 'monthlyBudget';
  warnBudget: boolean;
}
