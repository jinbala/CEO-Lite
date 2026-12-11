/** 周报固定四段模板（F5-04、F5-05）；纯函数，不调模型、不碰网络。 */

import type { WeeklyActivityRow, WeeklyNumbers } from './types.js';

export const WEEKLY_DOC_SECTIONS = [
  '本周完成',
  '本周问题',
  '经营数据摘要',
  '下周待办建议',
] as const;

export type WeeklyDocSection = (typeof WEEKLY_DOC_SECTIONS)[number];

export const WEEKLY_NO_DATA = '本周无数据';

export interface WeeklyDocInput {
  numbers: WeeklyNumbers;
  activity?: WeeklyActivityRow[] | undefined;
  missing?: string[] | undefined;
}

export interface WeeklyDocSectionOutput {
  title: WeeklyDocSection;
  lines: string[];
}

const CATEGORY_SHOP = '店铺日汇总';
const CATEGORY_PROFIT = '平台利润';
const CATEGORY_SNAPSHOT = '销量快照';
const CATEGORY_RESTOCK = '补货提醒';
const CATEGORY_TASKS = '任务';
const CATEGORY_ACTIVITY = '活动日志';

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function formatNumber(value: number | null): string {
  return isFiniteNumber(value) ? String(value) : '-';
}

function formatChangePct(value: number | null): string {
  if (!isFiniteNumber(value)) {
    return '无可比数据';
  }
  return `${value > 0 ? '+' : ''}${value}%`;
}

function mergedMissing(input: WeeklyDocInput): Set<string> {
  const names = [...(input.numbers.missing ?? []), ...(input.missing ?? [])];
  return new Set(names.filter((name) => typeof name === 'string' && name.length > 0));
}

function roleActivityTotals(numbers: WeeklyNumbers): { success: number; failed: number } {
  let success = 0;
  let failed = 0;
  for (const entry of numbers.activityByRole ?? []) {
    if (isFiniteNumber(entry.success)) {
      success += entry.success;
    }
    if (isFiniteNumber(entry.failed)) {
      failed += entry.failed;
    }
  }
  return { success, failed };
}

function failureText(numbers: WeeklyNumbers): string {
  const parts = (numbers.failures ?? []).map((entry) => `${entry.role} ${entry.count} 次`);
  return parts.length === 0 ? '' : parts.join('｜');
}

function completionSection(input: WeeklyDocInput, missing: Set<string>): string[] {
  const numbers = input.numbers;
  const lines: string[] = [];
  if (missing.has(CATEGORY_TASKS) || !isFiniteNumber(numbers.tasks?.completed)) {
    lines.push(`- 任务：${WEEKLY_NO_DATA}`);
  } else {
    lines.push(`- 任务：完成 ${numbers.tasks.completed} 项，未完成 ${numbers.tasks.open} 项`);
  }
  const totals = roleActivityTotals(numbers);
  const activityCount =
    input.activity === undefined ? totals.success + totals.failed : input.activity.length;
  if (missing.has(CATEGORY_ACTIVITY)) {
    lines.push(`- 活动：${WEEKLY_NO_DATA}`);
  } else {
    lines.push(
      `- 活动：${activityCount} 条记录，成功 ${totals.success} 次，失败 ${totals.failed} 次`,
    );
  }
  return lines;
}

function problemSection(input: WeeklyDocInput, missing: Set<string>): string[] {
  const numbers = input.numbers;
  const lines: string[] = [];
  if (missing.has(CATEGORY_ACTIVITY)) {
    lines.push(`- 失败：${WEEKLY_NO_DATA}`);
  } else {
    const text = failureText(numbers);
    lines.push(text === '' ? '- 失败：本周无失败记录' : `- 失败：${text}`);
  }
  if (missing.has(CATEGORY_SNAPSHOT)) {
    lines.push(`- 断货 SKC：${WEEKLY_NO_DATA}`);
  } else {
    lines.push(`- 断货 SKC：${formatNumber(numbers.outOfStockCount)} 个`);
  }
  return lines;
}

function businessSection(input: WeeklyDocInput, missing: Set<string>): string[] {
  const numbers = input.numbers;
  const lines: string[] = [];
  const shopMissing =
    missing.has(CATEGORY_SHOP) ||
    (numbers.orders === null && numbers.paidAmount === null && numbers.refundAmount === null);
  if (shopMissing) {
    lines.push(`- ${CATEGORY_SHOP}：${WEEKLY_NO_DATA}`);
  } else {
    lines.push(
      `- ${CATEGORY_SHOP}：订单量 ${formatNumber(numbers.orders)}｜付款金额 ${formatNumber(numbers.paidAmount)}｜退款金额 ${formatNumber(numbers.refundAmount)}（环比 ${formatChangePct(numbers.ordersChangePct)} / ${formatChangePct(numbers.paidChangePct)} / ${formatChangePct(numbers.refundChangePct)}）`,
    );
  }
  if (missing.has(CATEGORY_PROFIT) || !isFiniteNumber(numbers.profitTotal)) {
    lines.push(`- ${CATEGORY_PROFIT}：${WEEKLY_NO_DATA}`);
  } else {
    lines.push(`- ${CATEGORY_PROFIT}合计 ${numbers.profitTotal}`);
  }
  if (missing.has(CATEGORY_SNAPSHOT)) {
    lines.push(`- 库存快照：${WEEKLY_NO_DATA}`);
  } else {
    const bands = numbers.bandCounts;
    lines.push(
      `- 库存快照：热销 ${formatNumber(bands.hot)}｜稳定 ${formatNumber(bands.stable)}｜观察 ${formatNumber(bands.observe)}｜滞销 ${formatNumber(bands.slow)}｜断货 ${formatNumber(numbers.outOfStockCount)}`,
    );
  }
  if (missing.has(CATEGORY_RESTOCK) || !isFiniteNumber(numbers.restockReminders)) {
    lines.push(`- ${CATEGORY_RESTOCK}：${WEEKLY_NO_DATA}`);
  } else {
    lines.push(`- 补货提醒 ${numbers.restockReminders} 次`);
  }
  return lines;
}

function suggestionSection(input: WeeklyDocInput, missing: Set<string>): string[] {
  const numbers = input.numbers;
  const lines: string[] = [];
  if (missing.has(CATEGORY_TASKS)) {
    lines.push('- 补齐任务数据后重新生成周报');
  } else if (isFiniteNumber(numbers.tasks?.open) && numbers.tasks.open > 0) {
    lines.push(`- 跟进 ${numbers.tasks.open} 项未完成任务`);
  }
  const failures = failureText(numbers);
  if (!missing.has(CATEGORY_ACTIVITY) && failures !== '') {
    lines.push(`- 处理失败：${failures}`);
  }
  if (missing.has(CATEGORY_SNAPSHOT)) {
    lines.push('- 补齐库存快照数据');
  } else if (isFiniteNumber(numbers.outOfStockCount) && numbers.outOfStockCount > 0) {
    lines.push(`- 优先处理 ${numbers.outOfStockCount} 个断货 SKC`);
  }
  if (missing.has(CATEGORY_RESTOCK)) {
    lines.push('- 补齐补货提醒数据');
  } else if (isFiniteNumber(numbers.restockReminders) && numbers.restockReminders > 0) {
    lines.push(`- 复核 ${numbers.restockReminders} 次补货提醒`);
  }
  const missingBusiness = [CATEGORY_SHOP, CATEGORY_PROFIT].filter((name) => missing.has(name));
  if (missingBusiness.length > 0) {
    lines.push(`- 补齐经营数据：${missingBusiness.join('、')}`);
  }
  if (lines.length === 0) {
    lines.push('- 暂无待办建议');
  }
  return lines;
}

/** 返回固定顺序的四段内容，供文档接口和测试复用。 */
export function weeklyDocSections(input: WeeklyDocInput): WeeklyDocSectionOutput[] {
  const missing = mergedMissing(input);
  return [
    { title: '本周完成', lines: completionSection(input, missing) },
    { title: '本周问题', lines: problemSection(input, missing) },
    { title: '经营数据摘要', lines: businessSection(input, missing) },
    { title: '下周待办建议', lines: suggestionSection(input, missing) },
  ];
}

/** 生成周报文档正文：标题 + 固定四段；缺失类别由模板写“本周无数据”。 */
export function renderWeeklyDoc(input: WeeklyDocInput): string {
  const range = input.numbers.range;
  const lines = [`# 周报 ${range.from} ~ ${range.to}`];
  for (const section of weeklyDocSections(input)) {
    lines.push('', `## ${section.title}`, ...section.lines);
  }
  return lines.join('\n');
}
