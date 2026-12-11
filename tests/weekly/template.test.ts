import { describe, expect, it } from 'vitest';
import { renderWeeklyDoc } from '../../compute/src/modules/weekly/template.js';
import type { WeeklyActivityRow, WeeklyNumbers } from '../../compute/src/modules/weekly/index.js';

function makeNumbers(overrides: Partial<WeeklyNumbers> = {}): WeeklyNumbers {
  return {
    range: { from: '2026-12-07', to: '2026-12-13' },
    orders: 30,
    paidAmount: 3000,
    refundAmount: 50,
    ordersChangePct: 20,
    paidChangePct: 20,
    refundChangePct: 25,
    profitTotal: 60,
    bandCounts: { hot: 2, stable: 1, observe: 0, slow: 1 },
    outOfStockCount: 2,
    restockReminders: 3,
    tasks: { completed: 4, open: 2 },
    activityByRole: [
      { role: '秘书助理', success: 1, failed: 0 },
      { role: '运营助理', success: 1, failed: 1 },
    ],
    failures: [{ role: '运营助理', count: 1 }],
    missing: [],
    ...overrides,
  };
}

const activity: WeeklyActivityRow[] = [
  { date: '2026-12-07', role: '秘书助理', result: '成功' },
  { date: '2026-12-08', role: '运营助理', result: '成功' },
  { date: '2026-12-09', role: '运营助理', result: '失败' },
];

describe('renderWeeklyDoc 正常数据', () => {
  it('按固定顺序输出四段并填入数字（F5-04）', () => {
    const text = renderWeeklyDoc({ numbers: makeNumbers(), activity, missing: [] });

    const positions = ['本周完成', '本周问题', '经营数据摘要', '下周待办建议'].map((title) =>
      text.indexOf(`## ${title}`),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);

    expect(text).toContain('# 周报 2026-12-07 ~ 2026-12-13');
    expect(text).toContain('- 任务：完成 4 项，未完成 2 项');
    expect(text).toContain('- 活动：3 条记录，成功 2 次，失败 1 次');
    expect(text).toContain('- 失败：运营助理 1 次');
    expect(text).toContain('- 断货 SKC：2 个');
    expect(text).toContain(
      '- 店铺日汇总：订单量 30｜付款金额 3000｜退款金额 50（环比 +20% / +20% / +25%）',
    );
    expect(text).toContain('- 平台利润合计 60');
    expect(text).toContain('- 库存快照：热销 2｜稳定 1｜观察 0｜滞销 1｜断货 2');
    expect(text).toContain('- 补货提醒 3 次');
    expect(text).toContain('- 跟进 2 项未完成任务');
    expect(text).not.toContain('本周无数据');
  });
});

describe('renderWeeklyDoc 缺失一类', () => {
  it('平台利润缺失时只写该类无数据，其余照常（F5-05）', () => {
    const text = renderWeeklyDoc({
      numbers: makeNumbers({ profitTotal: null, missing: ['平台利润'] }),
      activity,
      missing: ['平台利润'],
    });

    expect(text).toContain('- 平台利润：本周无数据');
    expect(text).not.toContain('- 店铺日汇总：本周无数据');
    expect(text).not.toContain('- 库存快照：本周无数据');
    expect(text).toContain('订单量 30');
    expect(text).toContain('- 补齐经营数据：平台利润');
    expect(text.match(/本周无数据/g)?.length).toBe(1);
  });
});

describe('renderWeeklyDoc 全部缺失', () => {
  it('六个类别都写本周无数据，不编造数字', () => {
    const text = renderWeeklyDoc({
      numbers: makeNumbers({
        orders: null,
        paidAmount: null,
        refundAmount: null,
        ordersChangePct: null,
        paidChangePct: null,
        refundChangePct: null,
        profitTotal: null,
        bandCounts: { hot: 0, stable: 0, observe: 0, slow: 0 },
        outOfStockCount: 0,
        restockReminders: 0,
        tasks: { completed: 0, open: 0 },
        activityByRole: [],
        failures: [],
        missing: ['店铺日汇总', '平台利润', '销量快照', '补货提醒', '任务', '活动日志'],
      }),
      activity: [],
      missing: ['店铺日汇总', '平台利润', '销量快照', '补货提醒', '任务', '活动日志'],
    });

    expect(text).toContain('- 任务：本周无数据');
    expect(text).toContain('- 活动：本周无数据');
    expect(text).toContain('- 失败：本周无数据');
    expect(text).toContain('- 断货 SKC：本周无数据');
    expect(text).toContain('- 店铺日汇总：本周无数据');
    expect(text).toContain('- 平台利润：本周无数据');
    expect(text).toContain('- 库存快照：本周无数据');
    expect(text).toContain('- 补货提醒：本周无数据');
    expect((text.match(/本周无数据/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(text).toContain('## 下周待办建议');
    expect(text).toContain('- 补齐经营数据：店铺日汇总、平台利润');
  });
});

describe('renderWeeklyDoc 零值', () => {
  it('0 是有效数据，不当作缺失', () => {
    const text = renderWeeklyDoc({
      numbers: makeNumbers({
        orders: 0,
        paidAmount: 0,
        refundAmount: 0,
        ordersChangePct: null,
        paidChangePct: null,
        refundChangePct: null,
        profitTotal: 0,
        bandCounts: { hot: 0, stable: 0, observe: 0, slow: 0 },
        outOfStockCount: 0,
        restockReminders: 0,
        tasks: { completed: 0, open: 0 },
        activityByRole: [],
        failures: [],
        missing: [],
      }),
      activity: [],
      missing: [],
    });

    expect(text).not.toContain('本周无数据');
    expect(text).toContain('- 任务：完成 0 项，未完成 0 项');
    expect(text).toContain('订单量 0｜付款金额 0｜退款金额 0');
    expect(text).toContain('- 平台利润合计 0');
    expect(text).toContain('- 补货提醒 0 次');
    expect(text).toContain('- 断货 SKC：0 个');
    expect(text).toContain('- 暂无待办建议');
  });
});
