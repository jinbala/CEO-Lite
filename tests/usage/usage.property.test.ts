import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ModelPricing, ModelUsage } from '../../compute/src/core/types.js';
import { evaluateUsage, type UsageState } from '../../compute/src/modules/usage/index.js';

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

const START_STATE: UsageState = {
  day: '2026-12-01',
  dailyCount: 0,
  month: '2026-12',
  monthlyCost: 0,
};

const usageArbitrary: fc.Arbitrary<ModelUsage> = fc.record({
  promptCacheHitTokens: fc.integer({ min: 0, max: 100_000 }),
  promptCacheMissTokens: fc.integer({ min: 0, max: 100_000 }),
  outputTokens: fc.integer({ min: 0, max: 100_000 }),
});

/** 2026-12-01T00:00Z ~ 2026-12-31T00:00Z，始终落在北京时间的 12 月内。 */
const decemberArbitrary: fc.Arbitrary<Date> = fc
  .integer({ min: 0, max: 29 * 24 * 60 })
  .map((minutes) => new Date(Date.UTC(2026, 11, 1, 0, minutes)));

describe('额度属性（INV-11）', () => {
  it('月累计等于当月各次允许调用费用之和', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ usage: usageArbitrary, at: decemberArbitrary }), { maxLength: 60 }),
        fc.constantFrom<'chat' | 'weekly' | 'alert'>('chat', 'weekly', 'alert'),
        (calls, kind) => {
          let state = START_STATE;
          let sum = 0;
          for (const call of calls) {
            const result = evaluateUsage({
              usage: call.usage,
              pricing: PRICING,
              at: call.at,
              state,
              dailyLimit: 1000,
              warnBudget: 1000,
              pauseBudget: 1_000_000,
              kind,
            });
            if (result.decision.allowed) {
              sum += result.decision.cost;
            }
            state = result.nextState;
          }
          expect(Math.abs(state.monthlyCost - sum)).toBeLessThanOrEqual(calls.length * 1e-6);
        },
      ),
    );
  });

  it('对话类当日次数不超过上限，越界后的调用都被拒绝', () => {
    fc.assert(
      fc.property(
        fc.array(usageArbitrary, { minLength: 1, maxLength: 40 }),
        fc.integer({ min: 1, max: 20 }),
        (usages, dailyLimit) => {
          const at = new Date('2026-12-09T01:30:00.000Z');
          let state = START_STATE;
          let blocked = 0;
          for (const usage of usages) {
            const result = evaluateUsage({
              usage,
              pricing: PRICING,
              at,
              state,
              dailyLimit,
              warnBudget: 1000,
              pauseBudget: 1_000_000,
              kind: 'chat',
            });
            if (!result.decision.allowed) {
              blocked += 1;
              expect(result.decision.reason).toBe('dailyLimit');
            }
            state = result.nextState;
            expect(state.dailyCount).toBeLessThanOrEqual(dailyLimit);
          }
          expect(blocked).toBe(Math.max(0, usages.length - dailyLimit));
        },
      ),
    );
  });
});
