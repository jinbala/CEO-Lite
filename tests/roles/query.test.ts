import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { buildRoleIndex, type RoleSpec } from '../../compute/src/modules/roles/permissions.js';
import {
  DEFAULT_DAYS,
  DOC_CHAR_LIMIT,
  DOC_SELECT_LIMIT,
  describeQueries,
  LIST_DEFAULT_LIMIT,
  MAX_LIMIT,
  OVERSTOCK_PARAM,
  planQuery,
  type QueryName,
  type QueryPlan,
  type QueryPlanOk,
  QUERY_DEFINITIONS,
  QUERY_NAMES,
  queriesForRole,
  TOP_SALES_DEFAULT_LIMIT,
  unknownRoleQueries,
  VOID_DOC_PREFIX,
  windowLabel,
} from '../../compute/src/modules/roles/query.js';

const roles = (
  YAML.parse(readFileSync(path.join(process.cwd(), 'config/roles.yaml'), 'utf8')) as {
    roles: RoleSpec[];
  }
).roles;
const index = buildRoleIndex(roles);
const TODAY = '2026-12-11';

function plan(role: string, query: string, params: unknown = {}): QueryPlan {
  return planQuery(index, { role, query, params }, { today: TODAY });
}

function ok(role: string, query: string, params: unknown = {}): QueryPlanOk {
  const result = plan(role, query, params);
  if (!result.ok) {
    throw new Error(`${role}/${query} 应通过，实际：${JSON.stringify(result.error)}`);
  }
  return result;
}

function failed(role: string, query: string, params: unknown = {}) {
  const result = plan(role, query, params);
  if (result.ok) {
    throw new Error(`${role}/${query} 应拒绝，实际通过：${JSON.stringify(result)}`);
  }
  return result;
}

describe('预定义查询清单（F7-07、F7-08）', () => {
  it('清单正好 10 个查询，且注册表里的查询都有 Schema', () => {
    expect(QUERY_NAMES).toHaveLength(10);
    expect(Object.keys(QUERY_DEFINITIONS).sort()).toEqual([...QUERY_NAMES].sort());
    expect(unknownRoleQueries(roles)).toEqual([]);
  });

  it('每个查询都能由有权限的角色生成调用计划', () => {
    const cases: Array<[string, QueryName, Record<string, unknown>]> = [
      ['ops', 'topSales7d', {}],
      ['ops', 'shopDailyRange', { from: '2026-12-01', to: '2026-12-07' }],
      ['ops', 'platformProfitRange', { from: '2026-12-01', to: '2026-12-07' }],
      ['ops', 'currentRestockList', {}],
      ['ops', 'outOfStockSkc', {}],
      ['ops', 'overstockSkc', {}],
      ['ops', 'skcDetail', { skc: 'SKC-001' }],
      ['secretary', 'taskList', {}],
      ['secretary', 'activitySummary', {}],
      ['docs', 'docSearch', { keyword: '退款流程' }],
    ];
    expect(new Set(cases.map(([, query]) => query))).toEqual(new Set(QUERY_NAMES));
    for (const [role, query, params] of cases) {
      expect(ok(role, query, params).query, `${role}/${query}`).toBe(query);
    }
  });

  it('queriesForRole 按角色返回允许查询，describeQueries 生成固定说明', () => {
    expect(queriesForRole(index, 'ops')).toEqual(
      [
        'topSales7d',
        'shopDailyRange',
        'platformProfitRange',
        'currentRestockList',
        'outOfStockSkc',
        'overstockSkc',
        'skcDetail',
      ].sort(),
    );
    expect(queriesForRole(index, 'secretary')).toEqual(['activitySummary', 'taskList']);
    expect(queriesForRole(index, 'docs')).toEqual(['docSearch']);
    expect(queriesForRole(index, 'nobody')).toEqual([]);
    expect(describeQueries(['docSearch'])).toContain('docSearch：');
    expect(describeQueries([])).toBe('');
  });

  it('配置里拼错的查询会被 unknownRoleQueries 报出来（E-13）', () => {
    const broken: RoleSpec = {
      id: 'broken',
      name: '配置错误角色',
      app: 'S',
      promptTemplate: 'prompts/ops.md',
      readableTables: [],
      allowedActions: [],
      allowedQueries: ['topSales7d', 'topSales7Days'],
    };
    expect(unknownRoleQueries([...roles, broken])).toEqual([
      { role: 'broken', query: 'topSales7Days' },
    ]);
  });
});

describe('查询参数与窗口（F7-08、F7-14）', () => {
  it('topSales7d 默认截至今天，窗口 7 天，默认 3 条', () => {
    const result = ok('ops', 'topSales7d');
    expect(result.tables).toEqual(['salesStats', 'skcInventory']);
    expect(result.window).toEqual({ from: '2026-12-05', to: '2026-12-11', asOf: TODAY });
    expect(result.filter).toEqual([
      { table: 'salesStats', field: 'windowEnd', op: 'gte', value: '2026-12-05' },
      { table: 'salesStats', field: 'windowEnd', op: 'lte', value: TODAY },
    ]);
    expect(result.orderBy).toEqual({ field: 'paidUnits', direction: 'desc' });
    expect(result.limit).toBe(TOP_SALES_DEFAULT_LIMIT);
    expect(result.params).toEqual({ limit: TOP_SALES_DEFAULT_LIMIT, days: DEFAULT_DAYS });
    expect(windowLabel(result)).toBe('salesStats、skcInventory，统计窗口 2026-12-05 至 2026-12-11');
  });

  it('topSales7d 的 limit 可指定，数字字符串也接受', () => {
    expect(ok('ops', 'topSales7d', { limit: 5 }).limit).toBe(5);
    expect(ok('ops', 'topSales7d', { limit: '5' }).limit).toBe(5);
    expect(ok('ops', 'topSales7d', { limit: ' 7 ' }).limit).toBe(7);
  });

  it('shopDailyRange 使用指定窗口与 date 字段', () => {
    const result = ok('ops', 'shopDailyRange', { from: '2026-12-01', to: '2026-12-07' });
    expect(result.tables).toEqual(['shopDaily']);
    expect(result.window).toEqual({ from: '2026-12-01', to: '2026-12-07' });
    expect(result.filter).toEqual([
      { table: 'shopDaily', field: 'date', op: 'gte', value: '2026-12-01' },
      { table: 'shopDaily', field: 'date', op: 'lte', value: '2026-12-07' },
    ]);
  });

  it('platformProfitRange 使用 accountingDate 字段', () => {
    const result = ok('ops', 'platformProfitRange', { from: '2026-12-01', to: '2026-12-07' });
    expect(result.tables).toEqual(['platformProfit']);
    expect(result.filter).toEqual([
      { table: 'platformProfit', field: 'accountingDate', op: 'gte', value: '2026-12-01' },
      { table: 'platformProfit', field: 'accountingDate', op: 'lte', value: '2026-12-07' },
    ]);
  });

  it('日期只给一端时另一端按默认补齐；默认窗口为今天往前 6 天', () => {
    const onlyFrom = ok('ops', 'shopDailyRange', { from: '2026-12-03' });
    expect(onlyFrom.window).toEqual({ from: '2026-12-03', to: TODAY });
    const onlyTo = ok('ops', 'shopDailyRange', { to: '2026-12-07' });
    expect(onlyTo.window).toEqual({ from: '2026-12-01', to: '2026-12-07' });
    const defaulted = ok('ops', 'platformProfitRange');
    expect(defaulted.window).toEqual({ from: '2026-12-05', to: TODAY });
  });

  it('日期格式不合法、起止倒置都拒绝并指出参数', () => {
    for (const params of [{ from: '2026/12/01' }, { from: '2026-13-01' }, { to: '2026-12-32' }]) {
      const result = failed('ops', 'shopDailyRange', params);
      expect(result.error.code).toBe('bad_param');
      expect(result.error.issues?.[0]?.param).toMatch(/from|to/);
      expect(result.error.issues?.[0]?.expected).toContain('YYYY-MM-DD');
    }

    const reversed = failed('ops', 'shopDailyRange', {
      from: '2026-12-08',
      to: '2026-12-07',
    });
    expect(reversed.error.code).toBe('bad_param');
    expect(reversed.error.issues?.[0]).toMatchObject({
      param: 'from',
      expected: '不晚于 2026-12-07',
    });
  });

  it('activitySummary 汇总活动日志与周报归档', () => {
    const result = ok('secretary', 'activitySummary', {
      from: '2026-12-01',
      to: '2026-12-07',
    });
    expect(result.tables).toEqual(['activityLog', 'weeklyArchive']);
    expect(result.window).toEqual({ from: '2026-12-01', to: '2026-12-07' });
    expect(result.filter.every((item) => item.table === 'activityLog')).toBe(true);
  });
});

describe('limit 边界（1 ~ 50）', () => {
  const limitQueries: Array<[string, string]> = [
    ['ops', 'topSales7d'],
    ['ops', 'currentRestockList'],
    ['ops', 'outOfStockSkc'],
    ['ops', 'overstockSkc'],
  ];

  it.each(limitQueries)('%s/%s 接受 1 与 50', (role, query) => {
    expect(ok(role, query, { limit: 1 }).limit).toBe(1);
    expect(ok(role, query, { limit: MAX_LIMIT }).limit).toBe(MAX_LIMIT);
  });

  it.each(limitQueries)('%s/%s 拒绝 0、51、小数和文本', (role, query) => {
    for (const limit of [0, 51, -1, 1.5, 'x', '']) {
      if (limit === '') {
        continue;
      }
      const result = failed(role, query, { limit });
      expect(result.error.code).toBe('bad_param');
      expect(result.error.issues?.[0]).toMatchObject({
        param: 'limit',
        expected: `1~${MAX_LIMIT} 的整数`,
      });
    }
  });

  it('列表类查询默认 10 条；topSales7d 默认 3 条', () => {
    for (const query of ['currentRestockList', 'outOfStockSkc', 'overstockSkc']) {
      expect(ok('ops', query).limit).toBe(LIST_DEFAULT_LIMIT);
    }
    expect(ok('ops', 'topSales7d').limit).toBe(TOP_SALES_DEFAULT_LIMIT);
  });
});

describe('查询的业务过滤（F7-08）', () => {
  it('currentRestockList 只查 pending，按建议数量倒序', () => {
    const result = ok('ops', 'currentRestockList');
    expect(result.filter).toEqual([
      { table: 'restockList', field: 'status', op: 'eq', value: 'pending' },
    ]);
    expect(result.orderBy).toEqual({ field: 'suggestedQuantity', direction: 'desc' });
  });

  it('outOfStockSkc 查平台可售库存为 0', () => {
    const result = ok('ops', 'outOfStockSkc');
    expect(result.filter).toEqual([
      { table: 'skcInventory', field: 'platformStock', op: 'eq', value: 0 },
    ]);
    expect(result.orderBy).toEqual({ field: 'sales7d', direction: 'desc' });
  });

  it('overstockSkc 的阈值取补货参数，不在查询里写死', () => {
    const result = ok('ops', 'overstockSkc');
    expect(result.filter).toEqual([
      {
        table: 'skcInventory',
        field: 'stockSellDays',
        op: 'gte',
        value: `param:${OVERSTOCK_PARAM}`,
      },
    ]);
    expect(result.params).toMatchObject({ thresholdParam: OVERSTOCK_PARAM });
  });

  it('skcDetail 必须带 skc，按 SKC 精确过滤', () => {
    const result = ok('ops', 'skcDetail', { skc: ' SKC-001 ' });
    expect(result.filter).toEqual([
      { table: 'skcInventory', field: 'skc', op: 'eq', value: 'SKC-001' },
    ]);
    const missing = failed('ops', 'skcDetail');
    expect(missing.error.code).toBe('missing_param');
    expect(missing.error.issues?.[0]?.param).toBe('skc');
    expect(failed('ops', 'skcDetail', { skc: '   ' }).error.code).toBe('bad_param');
    expect(failed('ops', 'skcDetail', { skc: 123 }).error.code).toBe('bad_param');
  });

  it('taskList 默认只列未完成，可查全部并按截止日期升序', () => {
    const pending = ok('secretary', 'taskList');
    expect(pending.filter).toEqual([
      { table: 'tasks', field: 'completed', op: 'eq', value: false },
    ]);
    expect(pending.orderBy).toEqual({ field: 'due', direction: 'asc' });
    expect(pending.params).toEqual({ completed: 'false' });

    const all = ok('secretary', 'taskList', { completed: 'all' });
    expect(all.filter).toEqual([]);

    const due = ok('secretary', 'taskList', {
      completed: 'false',
      dueBefore: '2026-12-15',
    });
    expect(due.filter).toContainEqual({
      table: 'tasks',
      field: 'due',
      op: 'lte',
      value: '2026-12-15',
    });
  });

  it('taskList 的 completed 只接受 true / false / all', () => {
    expect(ok('secretary', 'taskList', { completed: true }).filter[0]?.value).toBe(true);
    for (const completed of ['done', '0', 'yes', 1]) {
      const result = failed('secretary', 'taskList', { completed });
      expect(result.error.code).toBe('bad_param');
      expect(result.error.issues?.[0]?.param).toBe('completed');
    }
  });

  it('docSearch 必须带 keyword，限制选 3 份并过滤作废文档', () => {
    const result = ok('docs', 'docSearch', { keyword: ' 退款 ' });
    expect(result.tables).toEqual(['knowledgeBase']);
    expect(result.source).toBe('knowledgeBase');
    expect(result.limit).toBe(DOC_SELECT_LIMIT);
    expect(result.filter).toEqual([
      {
        table: 'knowledgeBase',
        field: 'title',
        op: 'in',
        value: `not:${VOID_DOC_PREFIX}`,
      },
    ]);
    expect(result.params).toMatchObject({
      keyword: '退款',
      selectLimit: DOC_SELECT_LIMIT,
      charLimit: DOC_CHAR_LIMIT,
    });
    expect(failed('docs', 'docSearch').error.code).toBe('missing_param');
    expect(failed('docs', 'docSearch', { keyword: '' }).error.code).toBe('bad_param');
  });
});

describe('越权、未知与缺参数（EP-F7-05、EP-F7-04）', () => {
  it('未知角色先于查询校验拒绝', () => {
    const result = failed('nobody', 'topSales7d');
    expect(result.error.code).toBe('role_unknown');
    expect(result.auth).toBeUndefined();
  });

  it('未知查询拒绝，不落成“越权”', () => {
    const result = failed('ops', 'dropSalesTable');
    expect(result.error.code).toBe('query_unknown');
    expect(result.error.message).toContain('预定义查询');
  });

  it('角色不在允许清单里的查询一律拒绝', () => {
    expect(failed('ops', 'taskList').error.code).toBe('query_denied');
    expect(failed('ops', 'docSearch').error.code).toBe('query_denied');
    expect(failed('secretary', 'topSales7d').error.code).toBe('query_denied');
    expect(failed('docs', 'topSales7d').error.code).toBe('query_denied');
    expect(failed('docs', 'taskList').error.code).toBe('query_denied');
  });

  it('查询在允许清单里但读表权限不足也拒绝（表权限独立校验）', () => {
    const limited: RoleSpec = {
      id: 'limited',
      name: '受限助理',
      app: 'S',
      promptTemplate: 'prompts/docs.md',
      readableTables: [],
      allowedActions: [],
      allowedQueries: ['topSales7d'],
    };
    const limitedIndex = buildRoleIndex([...roles, limited]);
    const result = planQuery(limitedIndex, {
      role: 'limited',
      query: 'topSales7d',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('query_denied');
      expect(result.error.message).toContain('salesStats');
    }
  });

  it('params 不是对象时拒绝', () => {
    for (const params of [[], 'limit=5', 5]) {
      const result = failed('ops', 'topSales7d', params);
      expect(result.error.code).toBe('bad_param');
      expect(result.error.issues?.[0]?.param).toBe('params');
    }
    expect(ok('ops', 'topSales7d', null).limit).toBe(TOP_SALES_DEFAULT_LIMIT);
  });

  it('缺参数与未知查询不会执行任何表操作', () => {
    const result = failed('ops', 'skcDetail');
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('tables');
    expect(result).not.toHaveProperty('filter');
  });

  it('windowLabel 对无窗口查询返回空串', () => {
    expect(windowLabel(ok('secretary', 'taskList'))).toBe('');
    expect(windowLabel(ok('ops', 'currentRestockList'))).toBe('');
  });
});
