/** 日上限、月累计、预算提醒与暂停（F7-19、F7-20、INV-11）。 */

import { todayInShanghai } from '../../core/time.js';
import type { UsageDecision } from '../../core/types.js';
import { computeCost } from './pricing.js';
import { roundCost } from './round.js';
import type { EvaluateUsageInput, UsageState } from './types.js';

const MONTH_KEY_LENGTH = 7;
const CHAT_KIND = 'chat';

function monthOf(day: string): string {
  return day.slice(0, MONTH_KEY_LENGTH);
}

/**
 * 跨日清零当日次数，跨月清零月累计；日期按北京时间。
 * 输入状态里的 day/month 只是上一次写入的值，这里一律改写成 at 所属的日/月。
 */
export function rollover(state: UsageState, at: Date): UsageState {
  const day = todayInShanghai(at);
  const month = monthOf(day);
  return {
    day,
    dailyCount: state.day === day ? state.dailyCount : 0,
    month,
    monthlyCost: state.month === month ? state.monthlyCost : 0,
  };
}

/**
 * 判定本次调用是否允许，并给出写入 T-09/状态的下一个值。
 * - dailyLimit：当日次数上限，只有 chat 拒绝（周报、告警照常）。
 * - pauseBudget：本次费用会把月累计推到暂停线及以上时，chat 拒绝。
 * - warnBudget：月累计到提醒线时置位，不影响是否允许。
 * 被拒绝的调用没有真正发生：cost 仍按传入用量算出（调用方可用于“拒绝后的估算”），
 * 但不进入 nextState 的次数与月累计。
 */
export function evaluateUsage(input: EvaluateUsageInput): {
  decision: UsageDecision;
  nextState: UsageState;
} {
  const state = rollover(input.state, input.at);
  const cost = computeCost(input.usage, input.pricing, input.at);
  const isChat = input.kind === CHAT_KIND;

  let reason: UsageDecision['reason'] = 'ok';
  if (isChat && state.dailyCount >= input.dailyLimit) {
    reason = 'dailyLimit';
  } else if (isChat && state.monthlyCost + cost >= input.pauseBudget) {
    reason = 'monthlyBudget';
  }

  const allowed = reason === 'ok';
  const dailyCount = allowed ? state.dailyCount + 1 : state.dailyCount;
  const monthlyCost = allowed ? roundCost(state.monthlyCost + cost) : state.monthlyCost;

  return {
    decision: {
      cost,
      dailyCount,
      monthlyCost,
      allowed,
      reason,
      warnBudget: monthlyCost >= input.warnBudget,
    },
    nextState: { ...state, dailyCount, monthlyCost },
  };
}
