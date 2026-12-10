import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, weekRange } from '../../compute/src/core/time.js';
import { weeklyNumbers } from '../../compute/src/modules/weekly/index.js';

const dateArbitrary = fc
  .integer({ min: -400, max: 400 })
  .map((offset) => addDays('2026-01-01', offset));

describe('周报边界（INV-16）', () => {
  it('每个日期恰好属于一个自然周，相邻周首尾相连不重叠', () => {
    fc.assert(
      fc.property(dateArbitrary, (date) => {
        const week = weekRange(date);
        expect(date >= week.start).toBe(true);
        expect(date <= week.end).toBe(true);
        const next = weekRange(addDays(date, 7));
        expect(addDays(week.end, 1)).toBe(next.start);
        expect(week.end < next.start).toBe(true);
        expect(week.start <= date && date <= week.end).toBe(true);
      }),
    );
  });

  it('周报范围恒等于给定日期所在的自然周', () => {
    fc.assert(
      fc.property(
        dateArbitrary,
        fc.array(fc.integer({ min: -10, max: 10 }), { maxLength: 20 }),
        (from, offsets) => {
          const week = weekRange(from);
          const shopDaily = offsets.map((offset, index) => ({
            date: addDays(from, offset),
            orders: index,
            paidAmount: index,
            refundAmount: null,
          }));
          const numbers = weeklyNumbers({
            from,
            to: addDays(from, 3),
            shopDaily,
            platformProfit: [],
            skcSnapshot: [],
            restockReminderCount: 0,
            tasks: { completed: 0, open: 0 },
            activity: [],
            previous: { orders: null, paidAmount: null, refundAmount: null },
          });
          expect(numbers.range).toEqual({ from: week.start, to: week.end });
          const expected = shopDaily
            .filter((row) => row.date >= week.start && row.date <= week.end)
            .map((row) => row.orders);
          expect(numbers.orders).toBe(
            expected.length === 0 ? null : expected.reduce((sum, value) => sum + value, 0),
          );
        },
      ),
    );
  });
});
