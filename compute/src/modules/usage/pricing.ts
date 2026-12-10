/** 高峰判定与单次费用估算（F7-17、F7-18、F7-21）。 */

import { parseClock, shanghaiTimeParts, todayInShanghai, weekday } from '../../core/time.js';
import type { ModelPricing, ModelUsage } from '../../core/types.js';
import { roundCost } from './round.js';

const MINUTES_PER_HOUR = 60;
const TOKENS_PER_MILLION = 1_000_000;
/** 高峰时段按全额计价，非高峰乘 pricing.offPeakMultiplier（F7-17“其余时段减半”）。 */
const PEAK_MULTIPLIER = 1;
/** 自然周里的工作日：周一（1）到周五（5）；0 是周日（G-01）。 */
const FIRST_WORKDAY = 1;
const LAST_WORKDAY = 5;

/**
 * 是否处于高峰时段：北京时间、工作日、窗口内。
 * 窗口按 `[start, end)` 判定（9:00–12:00 含 9:00、不含 12:00），窗口来自配置。
 */
export function isPeakTime(at: Date, peakWindows: Array<{ start: string; end: string }>): boolean {
  const day = weekday(todayInShanghai(at));
  if (day < FIRST_WORKDAY || day > LAST_WORKDAY) {
    return false;
  }
  const { hour, minute } = shanghaiTimeParts(at);
  const current = hour * MINUTES_PER_HOUR + minute;
  return peakWindows.some((window) => {
    const start = parseClock(window.start);
    const end = parseClock(window.end);
    return current >= start && current < end;
  });
}

/** 单次调用费用（元）：每百万 token 计价，非高峰乘 offPeakMultiplier，保留 6 位小数。 */
export function computeCost(usage: ModelUsage, pricing: ModelPricing, at: Date): number {
  const multiplier = isPeakTime(at, pricing.peakWindows)
    ? PEAK_MULTIPLIER
    : pricing.offPeakMultiplier;
  const amount =
    (usage.promptCacheHitTokens * pricing.hitInputPerMillion +
      usage.promptCacheMissTokens * pricing.missInputPerMillion +
      usage.outputTokens * pricing.outputPerMillion) /
    TOKENS_PER_MILLION;
  return roundCost(amount * multiplier);
}
