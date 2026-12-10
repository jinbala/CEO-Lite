/** 周报数字汇总（F5-01 ~ F5-05、EP-F5-01）。范围是北京时间自然周（周一到周日）。 */

import { round2 } from '../../core/numbers.js';
import { addDays, weekRange } from '../../core/time.js';
import type { SalesBand } from '../../core/types.js';
import type {
  WeeklyActivityRow,
  WeeklyFailure,
  WeeklyNumbers,
  WeeklyNumbersInput,
  WeeklyRoleActivity,
} from './types.js';

/** 缺失类别名（F5-05）：正文按类别写“本周无数据”，顺序固定。 */
const CATEGORY_SHOP = '店铺日汇总';
const CATEGORY_PROFIT = '平台利润';
const CATEGORY_SNAPSHOT = '销量快照';
const CATEGORY_RESTOCK = '补货提醒';
const CATEGORY_TASKS = '任务';
const CATEGORY_ACTIVITY = '活动日志';

const RESULT_SUCCESS = '成功';
const RESULT_FAILURE = '失败';

const DAYS_PER_WEEK = 7;
const PERCENT_BASE = 100;

function sumOrNull(values: Array<number | null>): number | null {
  let total = 0;
  let counted = 0;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      total += value;
      counted += 1;
    }
  }
  return counted === 0 ? null : total;
}

/** 环比百分比（保留 2 位）；分母为 0 或任一值缺失时返回 null，不编造（F5-05、G-14）。 */
function changePct(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) {
    return null;
  }
  if (!Number.isFinite(current) || !Number.isFinite(previous)) {
    return null;
  }
  return round2(((current - previous) / previous) * PERCENT_BASE);
}

function isCount(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function countOrZero(value: number): number {
  return isCount(value) ? value : 0;
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function summarizeActivity(rows: WeeklyActivityRow[]): {
  activityByRole: WeeklyRoleActivity[];
  failures: WeeklyFailure[];
} {
  const byRole = new Map<string, WeeklyRoleActivity>();
  for (const row of rows) {
    const entry = byRole.get(row.role) ?? { role: row.role, success: 0, failed: 0 };
    if (row.result === RESULT_SUCCESS) {
      entry.success += 1;
    } else if (row.result === RESULT_FAILURE) {
      entry.failed += 1;
    }
    byRole.set(row.role, entry);
  }
  const activityByRole = [...byRole.values()].sort((left, right) =>
    compareText(left.role, right.role),
  );
  const failures = activityByRole
    .filter((entry) => entry.failed > 0)
    .map((entry) => ({ role: entry.role, count: entry.failed }))
    .sort((left, right) => right.count - left.count || compareText(left.role, right.role));
  return { activityByRole, failures };
}

export function weeklyNumbers(input: WeeklyNumbersInput): WeeklyNumbers {
  const { start, end } = weekRange(input.from);
  const inRange = (date: string): boolean => date >= start && date <= end;

  const shopRows = input.shopDaily.filter((row) => inRange(row.date));
  const orders = sumOrNull(shopRows.map((row) => row.orders));
  const paidAmount = sumOrNull(shopRows.map((row) => row.paidAmount));
  const refundAmount = sumOrNull(shopRows.map((row) => row.refundAmount));

  const profitRows = input.platformProfit.filter((row) => inRange(row.accountingDate));
  const profitTotal = sumOrNull(profitRows.map((row) => row.profit));

  const bandCounts: Record<SalesBand, number> = { hot: 0, stable: 0, observe: 0, slow: 0 };
  let outOfStockCount = 0;
  for (const row of input.skcSnapshot) {
    bandCounts[row.band] += 1;
    if (row.outOfStock) {
      outOfStockCount += 1;
    }
  }

  const activityRows = input.activity.filter((row) => inRange(row.date));
  const { activityByRole, failures } = summarizeActivity(activityRows);

  const missing: string[] = [];
  if (orders === null && paidAmount === null && refundAmount === null) {
    missing.push(CATEGORY_SHOP);
  }
  if (profitTotal === null) {
    missing.push(CATEGORY_PROFIT);
  }
  if (input.skcSnapshot.length === 0) {
    missing.push(CATEGORY_SNAPSHOT);
  }
  if (!isCount(input.restockReminderCount)) {
    missing.push(CATEGORY_RESTOCK);
  }
  if (!isCount(input.tasks.completed) || !isCount(input.tasks.open)) {
    missing.push(CATEGORY_TASKS);
  }
  if (activityRows.length === 0) {
    missing.push(CATEGORY_ACTIVITY);
  }

  return {
    range: { from: start, to: end },
    orders,
    paidAmount,
    refundAmount,
    ordersChangePct: changePct(orders, input.previous.orders),
    paidChangePct: changePct(paidAmount, input.previous.paidAmount),
    refundChangePct: changePct(refundAmount, input.previous.refundAmount),
    profitTotal,
    bandCounts,
    outOfStockCount,
    restockReminders: countOrZero(input.restockReminderCount),
    tasks: {
      completed: countOrZero(input.tasks.completed),
      open: countOrZero(input.tasks.open),
    },
    activityByRole,
    failures,
    missing,
  };
}

/** 给定周一，返回上上周一到上上周日（F5-02 的环比口径）。 */
export function previousWeekFrom(from: string): { from: string; to: string } {
  const current = weekRange(from);
  const start = addDays(current.start, -DAYS_PER_WEEK);
  return { from: start, to: addDays(start, DAYS_PER_WEEK - 1) };
}
