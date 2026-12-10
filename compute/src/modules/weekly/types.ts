/** 周报数字的类型（X-04、F5-02、INV-16）。 */

import type { SalesBand } from '../../core/types.js';

export interface WeeklyShopDailyRow {
  date: string;
  orders: number | null;
  paidAmount: number | null;
  refundAmount: number | null;
}

export interface WeeklyPlatformProfitRow {
  accountingDate: string;
  profit: number | null;
}

export interface WeeklySkcRow {
  band: SalesBand;
  outOfStock: boolean;
}

export interface WeeklyActivityRow {
  date: string;
  role: string;
  result: '成功' | '失败' | '待确认';
}

/** 上上周的三个门店口径合计，只用于算环比。 */
export interface WeeklyPreviousTotals {
  orders: number | null;
  paidAmount: number | null;
  refundAmount: number | null;
}

export interface WeeklyNumbersInput {
  from: string;
  to: string;
  shopDaily: WeeklyShopDailyRow[];
  platformProfit: WeeklyPlatformProfitRow[];
  skcSnapshot: WeeklySkcRow[];
  restockReminderCount: number;
  tasks: { completed: number; open: number };
  activity: WeeklyActivityRow[];
  previous: WeeklyPreviousTotals;
}

export interface WeeklyRoleActivity {
  role: string;
  success: number;
  failed: number;
}

export interface WeeklyFailure {
  role: string;
  count: number;
}

export interface WeeklyNumbers {
  range: { from: string; to: string };
  orders: number | null;
  paidAmount: number | null;
  refundAmount: number | null;
  ordersChangePct: number | null;
  paidChangePct: number | null;
  refundChangePct: number | null;
  profitTotal: number | null;
  bandCounts: { hot: number; stable: number; observe: number; slow: number };
  outOfStockCount: number;
  restockReminders: number;
  tasks: { completed: number; open: number };
  activityByRole: WeeklyRoleActivity[];
  failures: WeeklyFailure[];
  missing: string[];
}
