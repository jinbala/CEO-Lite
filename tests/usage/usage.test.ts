import { describe, expect, it } from 'vitest';
import type { ModelPricing, ModelUsage } from '../../compute/src/core/types.js';
import {
  computeCost,
  type EvaluateUsageInput,
  evaluateUsage,
  isPeakTime,
  rollover,
  type UsageState,
} from '../../compute/src/modules/usage/index.js';

const PRICING: ModelPricing = {
  hitInputPerMillion: 0.04,
  missInputPerMillion: 2,
  outputPerMillion: 8,
  offPeakMultiplier: 0.5,
  peakWindows: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
};

const USAGE: ModelUsage = {
  promptCacheHitTokens: 0,
  promptCacheMissTokens: 5000,
  outputTokens: 1000,
};

/** 2026-12-09 是周三。 */
const WEDNESDAY_0930 = new Date('2026-12-09T01:30:00.000Z');
const SATURDAY_1000 = new Date('2026-12-12T02:00:00.000Z');

const EMPTY_STATE: UsageState = {
  day: '2026-12-09',
  dailyCount: 0,
  month: '2026-12',
  monthlyCost: 0,
};

function input(overrides: Partial<EvaluateUsageInput> = {}): EvaluateUsageInput {
  return {
    usage: USAGE,
    pricing: PRICING,
    at: WEDNESDAY_0930,
    state: EMPTY_STATE,
    dailyLimit: 150,
    warnBudget: 80,
    pauseBudget: 100,
    kind: 'chat',
    ...overrides,
  };
}

describe('isPeakTime', () => {
  it('工作日高峰窗口按北京时间，起点含、终点不含', () => {
    expect(isPeakTime(new Date('2026-12-09T01:00:00.000Z'), PRICING.peakWindows)).toBe(true);
    expect(isPeakTime(new Date('2026-12-09T03:59:00.000Z'), PRICING.peakWindows)).toBe(true);
    expect(isPeakTime(new Date('2026-12-09T04:00:00.000Z'), PRICING.peakWindows)).toBe(false);
    expect(isPeakTime(new Date('2026-12-09T06:00:00.000Z'), PRICING.peakWindows)).toBe(true);
    expect(isPeakTime(new Date('2026-12-09T10:00:00.000Z'), PRICING.peakWindows)).toBe(false);
  });

  it('午休和夜间不算高峰', () => {
    expect(isPeakTime(new Date('2026-12-09T05:00:00.000Z'), PRICING.peakWindows)).toBe(false);
    expect(isPeakTime(new Date('2026-12-09T14:00:00.000Z'), PRICING.peakWindows)).toBe(false);
  });

  it('周末全天不算高峰', () => {
    expect(isPeakTime(SATURDAY_1000, PRICING.peakWindows)).toBe(false);
    expect(isPeakTime(new Date('2026-12-13T02:00:00.000Z'), PRICING.peakWindows)).toBe(false);
  });

  it('没有配置窗口时不算高峰', () => {
    expect(isPeakTime(WEDNESDAY_0930, [])).toBe(false);
  });
});

describe('computeCost', () => {
  it('每百万 token 计价，高峰价 0.018 元（F7-21）', () => {
    expect(computeCost(USAGE, PRICING, WEDNESDAY_0930)).toBe(0.018);
  });

  it('非高峰乘 offPeakMultiplier', () => {
    expect(computeCost(USAGE, PRICING, SATURDAY_1000)).toBe(0.009);
  });

  it('命中、未命中、输出分别按各自单价计算', () => {
    const usage: ModelUsage = {
      promptCacheHitTokens: 1_000_000,
      promptCacheMissTokens: 0,
      outputTokens: 1_000_000,
    };
    expect(computeCost(usage, PRICING, WEDNESDAY_0930)).toBe(8.04);
  });

  it('结果保留 6 位小数', () => {
    const usage: ModelUsage = {
      promptCacheHitTokens: 1,
      promptCacheMissTokens: 0,
      outputTokens: 0,
    };
    expect(computeCost(usage, PRICING, WEDNESDAY_0930)).toBe(0);
  });
});

describe('rollover', () => {
  it('同日同月不变', () => {
    const state: UsageState = {
      day: '2026-12-09',
      dailyCount: 7,
      month: '2026-12',
      monthlyCost: 3,
    };
    expect(rollover(state, WEDNESDAY_0930)).toEqual(state);
  });

  it('跨日清零当日次数，保留月累计', () => {
    const state: UsageState = {
      day: '2026-12-08',
      dailyCount: 7,
      month: '2026-12',
      monthlyCost: 3,
    };
    expect(rollover(state, WEDNESDAY_0930)).toEqual({
      day: '2026-12-09',
      dailyCount: 0,
      month: '2026-12',
      monthlyCost: 3,
    });
  });

  it('跨月同时清零', () => {
    const state: UsageState = {
      day: '2026-11-30',
      dailyCount: 7,
      month: '2026-11',
      monthlyCost: 3,
    };
    expect(rollover(state, new Date('2026-12-01T02:00:00.000Z'))).toEqual({
      day: '2026-12-01',
      dailyCount: 0,
      month: '2026-12',
      monthlyCost: 0,
    });
  });

  it('按北京时间跨日，不按 UTC', () => {
    const state: UsageState = {
      day: '2026-12-09',
      dailyCount: 4,
      month: '2026-12',
      monthlyCost: 1,
    };
    // 2026-12-09T16:30Z = 北京时间 2026-12-10 00:30
    expect(rollover(state, new Date('2026-12-09T16:30:00.000Z')).day).toBe('2026-12-10');
    expect(rollover(state, new Date('2026-12-09T16:30:00.000Z')).dailyCount).toBe(0);
  });
});

describe('evaluateUsage', () => {
  it('正常对话：允许并累加次数与费用', () => {
    const { decision, nextState } = evaluateUsage(input());
    expect(decision).toEqual({
      cost: 0.018,
      dailyCount: 1,
      monthlyCost: 0.018,
      allowed: true,
      reason: 'ok',
      warnBudget: false,
    });
    expect(nextState).toEqual({
      day: '2026-12-09',
      dailyCount: 1,
      month: '2026-12',
      monthlyCost: 0.018,
    });
  });

  it('日上限 150：第 150 次允许，第 151 次拒绝', () => {
    const at99 = evaluateUsage(
      input({ state: { day: '2026-12-09', dailyCount: 149, month: '2026-12', monthlyCost: 0 } }),
    );
    expect(at99.decision.allowed).toBe(true);
    expect(at99.decision.dailyCount).toBe(150);

    const at100 = evaluateUsage(
      input({ state: { day: '2026-12-09', dailyCount: 150, month: '2026-12', monthlyCost: 0 } }),
    );
    expect(at100.decision.allowed).toBe(false);
    expect(at100.decision.reason).toBe('dailyLimit');
    expect(at100.nextState.dailyCount).toBe(150);
  });

  it('达到日上限后周报和告警仍允许', () => {
    const full: UsageState = {
      day: '2026-12-09',
      dailyCount: 150,
      month: '2026-12',
      monthlyCost: 0,
    };
    expect(evaluateUsage(input({ state: full, kind: 'weekly' })).decision.allowed).toBe(true);
    expect(evaluateUsage(input({ state: full, kind: 'alert' })).decision.allowed).toBe(true);
    expect(evaluateUsage(input({ state: full, kind: 'weekly' })).nextState.dailyCount).toBe(151);
  });

  it('月累计到 80 元置提醒标记但不拦对话', () => {
    const near: UsageState = {
      day: '2026-12-09',
      dailyCount: 10,
      month: '2026-12',
      monthlyCost: 80,
    };
    const { decision } = evaluateUsage(input({ state: near }));
    expect(decision.allowed).toBe(true);
    expect(decision.warnBudget).toBe(true);
    expect(decision.reason).toBe('ok');
  });

  it('月累计到 100 元暂停对话', () => {
    const paused: UsageState = {
      day: '2026-12-09',
      dailyCount: 10,
      month: '2026-12',
      monthlyCost: 100,
    };
    const { decision, nextState } = evaluateUsage(input({ state: paused }));
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('monthlyBudget');
    expect(nextState.monthlyCost).toBe(100);
  });

  it('本次费用会越过暂停线时也拒绝', () => {
    const near: UsageState = {
      day: '2026-12-09',
      dailyCount: 10,
      month: '2026-12',
      monthlyCost: 99.99,
    };
    expect(evaluateUsage(input({ state: near })).decision.reason).toBe('monthlyBudget');
  });

  it('暂停线只拦对话，周报和告警照常记账', () => {
    const paused: UsageState = {
      day: '2026-12-09',
      dailyCount: 10,
      month: '2026-12',
      monthlyCost: 100,
    };
    const weekly = evaluateUsage(input({ state: paused, kind: 'weekly' }));
    expect(weekly.decision.allowed).toBe(true);
    expect(weekly.nextState.monthlyCost).toBe(100.018);
    const alert = evaluateUsage(input({ state: paused, kind: 'alert' }));
    expect(alert.decision.allowed).toBe(true);
    expect(alert.decision.reason).toBe('ok');
  });

  it('跨日判定使用新的一天', () => {
    const yesterday: UsageState = {
      day: '2026-12-08',
      dailyCount: 120,
      month: '2026-12',
      monthlyCost: 40,
    };
    const { decision, nextState } = evaluateUsage(input({ state: yesterday }));
    expect(decision.dailyCount).toBe(1);
    expect(nextState.monthlyCost).toBe(40.018);
  });

  it('跨月判定清零月累计', () => {
    const november: UsageState = {
      day: '2026-11-30',
      dailyCount: 90,
      month: '2026-11',
      monthlyCost: 99,
    };
    const { decision } = evaluateUsage(
      input({ state: november, at: new Date('2026-12-01T02:00:00.000Z') }),
    );
    expect(decision.allowed).toBe(true);
    expect(decision.monthlyCost).toBe(0.018);
  });
});
