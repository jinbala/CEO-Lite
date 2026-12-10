/** 模型用量记账与额度判定的类型（X-05、EP-F7-06）。 */

import type { ModelPricing, ModelUsage } from '../../core/types.js';

/** 一次模型调用的类别：只有对话类受日上限与预算暂停约束（F7-19、F7-20）。 */
export type UsageKind = 'chat' | 'weekly' | 'alert';

/** 用量状态：日按北京时间，月为自然月（G-01、C-11）。 */
export interface UsageState {
  day: string;
  dailyCount: number;
  month: string;
  monthlyCost: number;
}

export interface EvaluateUsageInput {
  usage: ModelUsage;
  pricing: ModelPricing;
  at: Date;
  state: UsageState;
  dailyLimit: number;
  warnBudget: number;
  pauseBudget: number;
  kind: UsageKind;
}
