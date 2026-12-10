import { describe, expect, it } from 'vitest';
import {
  previousWeekFrom,
  type WeeklyNumbersInput,
  weeklyNumbers,
} from '../../compute/src/modules/weekly/index.js';

function makeInput(overrides: Partial<WeeklyNumbersInput> = {}): WeeklyNumbersInput {
  return {
    from: '2026-12-07',
    to: '2026-12-13',
    shopDaily: [
      { date: '2026-12-07', orders: 10, paidAmount: 1000, refundAmount: 20 },
      { date: '2026-12-08', orders: 20, paidAmount: 2000, refundAmount: 30 },
      { date: '2026-12-14', orders: 100, paidAmount: 9000, refundAmount: 900 },
    ],
    platformProfit: [
      { accountingDate: '2026-12-07', profit: 100 },
      { accountingDate: '2026-12-08', profit: -40 },
      { accountingDate: '2026-12-14', profit: 999 },
    ],
    skcSnapshot: [
      { band: 'hot', outOfStock: true },
      { band: 'hot', outOfStock: false },
      { band: 'slow', outOfStock: true },
    ],
    restockReminderCount: 3,
    tasks: { completed: 4, open: 2 },
    activity: [
      { date: '2026-12-07', role: '运营助理', result: '成功' },
      { date: '2026-12-07', role: '运营助理', result: '失败' },
      { date: '2026-12-08', role: '秘书助理', result: '成功' },
      { date: '2026-12-08', role: '秘书助理', result: '待确认' },
      { date: '2026-12-14', role: '资料助理', result: '失败' },
    ],
    previous: { orders: 25, paidAmount: 2500, refundAmount: 40 },
    ...overrides,
  };
}

describe('weeklyNumbers 正常汇总', () => {
  it('合计、档位、任务、活动与环比都对得上（F5-02）', () => {
    expect(weeklyNumbers(makeInput())).toEqual({
      range: { from: '2026-12-07', to: '2026-12-13' },
      orders: 30,
      paidAmount: 3000,
      refundAmount: 50,
      ordersChangePct: 20,
      paidChangePct: 20,
      refundChangePct: 25,
      profitTotal: 60,
      bandCounts: { hot: 2, stable: 0, observe: 0, slow: 1 },
      outOfStockCount: 2,
      restockReminders: 3,
      tasks: { completed: 4, open: 2 },
      activityByRole: [
        { role: '秘书助理', success: 1, failed: 0 },
        { role: '运营助理', success: 1, failed: 1 },
      ],
      failures: [{ role: '运营助理', count: 1 }],
      missing: [],
    });
  });

  it('范围外的行不计入任何数字', () => {
    const numbers = weeklyNumbers(makeInput());
    expect(numbers.orders).toBe(30);
    expect(numbers.profitTotal).toBe(60);
    expect(numbers.activityByRole.map((entry) => entry.role)).not.toContain('资料助理');
  });

  it('待确认既不记成功也不记失败', () => {
    const numbers = weeklyNumbers(makeInput());
    const secretary = numbers.activityByRole.find((entry) => entry.role === '秘书助理');
    expect(secretary).toEqual({ role: '秘书助理', success: 1, failed: 0 });
    expect(numbers.failures).toEqual([{ role: '运营助理', count: 1 }]);
  });
});

describe('跨月周', () => {
  it('2026-12-28 ~ 2027-01-03 两个月的日期都算进来', () => {
    const numbers = weeklyNumbers(
      makeInput({
        from: '2026-12-28',
        to: '2027-01-03',
        shopDaily: [
          { date: '2026-12-31', orders: 5, paidAmount: 500, refundAmount: 5 },
          { date: '2027-01-01', orders: 7, paidAmount: 700, refundAmount: 7 },
          { date: '2027-01-04', orders: 100, paidAmount: 100, refundAmount: 100 },
        ],
        platformProfit: [
          { accountingDate: '2026-12-31', profit: 10 },
          { accountingDate: '2027-01-01', profit: 20 },
        ],
      }),
    );
    expect(numbers.range).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    expect(numbers.orders).toBe(12);
    expect(numbers.paidAmount).toBe(1200);
    expect(numbers.profitTotal).toBe(30);
  });

  it('传入周三也只取所在自然周', () => {
    expect(weeklyNumbers(makeInput({ from: '2026-12-09', to: '2026-12-09' })).range).toEqual({
      from: '2026-12-07',
      to: '2026-12-13',
    });
  });
});

describe('环比（F5-05、G-14）', () => {
  it('上上周为 0 时返回 null', () => {
    const numbers = weeklyNumbers(
      makeInput({ previous: { orders: 0, paidAmount: 0, refundAmount: 0 } }),
    );
    expect(numbers.ordersChangePct).toBeNull();
    expect(numbers.paidChangePct).toBeNull();
    expect(numbers.refundChangePct).toBeNull();
  });

  it('上上周缺值时返回 null', () => {
    const numbers = weeklyNumbers(
      makeInput({ previous: { orders: null, paidAmount: null, refundAmount: null } }),
    );
    expect(numbers.ordersChangePct).toBeNull();
    expect(numbers.paidChangePct).toBeNull();
  });

  it('只有一项缺值时其余照常算', () => {
    const numbers = weeklyNumbers(
      makeInput({ previous: { orders: 25, paidAmount: null, refundAmount: 50 } }),
    );
    expect(numbers.ordersChangePct).toBe(20);
    expect(numbers.paidChangePct).toBeNull();
    expect(numbers.refundChangePct).toBe(0);
  });
});

describe('缺失数据（F5-05）', () => {
  it('全部缺失时 missing 覆盖六个类别', () => {
    const numbers = weeklyNumbers(
      makeInput({
        shopDaily: [],
        platformProfit: [],
        skcSnapshot: [],
        restockReminderCount: Number.NaN,
        tasks: { completed: Number.NaN, open: Number.NaN },
        activity: [],
      }),
    );
    expect(numbers.missing).toEqual([
      '店铺日汇总',
      '平台利润',
      '销量快照',
      '补货提醒',
      '任务',
      '活动日志',
    ]);
    expect(numbers.orders).toBeNull();
    expect(numbers.paidAmount).toBeNull();
    expect(numbers.refundAmount).toBeNull();
    expect(numbers.profitTotal).toBeNull();
    expect(numbers.ordersChangePct).toBeNull();
    expect(numbers.bandCounts).toEqual({ hot: 0, stable: 0, observe: 0, slow: 0 });
    expect(numbers.activityByRole).toEqual([]);
    expect(numbers.failures).toEqual([]);
  });

  it('只有店铺日汇总缺失时其他类别不进 missing', () => {
    const numbers = weeklyNumbers(makeInput({ shopDaily: [] }));
    expect(numbers.missing).toEqual(['店铺日汇总']);
    expect(numbers.orders).toBeNull();
  });

  it('整类没有可加的值才算缺失，部分日期有值就照常求和', () => {
    const numbers = weeklyNumbers(
      makeInput({
        shopDaily: [
          { date: '2026-12-07', orders: 10, paidAmount: null, refundAmount: null },
          { date: '2026-12-08', orders: 5, paidAmount: 500, refundAmount: null },
        ],
      }),
    );
    expect(numbers.orders).toBe(15);
    expect(numbers.paidAmount).toBe(500);
    expect(numbers.refundAmount).toBeNull();
    expect(numbers.missing).toEqual([]);
  });

  it('任务数为 0 是有效数据，不算缺失', () => {
    expect(weeklyNumbers(makeInput({ tasks: { completed: 0, open: 0 } })).missing).toEqual([]);
  });
});

describe('previousWeekFrom', () => {
  it('给定周一返回上上周一到周日', () => {
    expect(previousWeekFrom('2026-12-07')).toEqual({ from: '2026-11-30', to: '2026-12-06' });
  });

  it('给周中日期也按所在自然周回退', () => {
    expect(previousWeekFrom('2026-12-09')).toEqual({ from: '2026-11-30', to: '2026-12-06' });
  });

  it('跨年回退正确', () => {
    expect(previousWeekFrom('2026-12-28')).toEqual({ from: '2026-12-21', to: '2026-12-27' });
  });
});
