/** 预定义查询（F7-08、EP-F7-02）：每个查询的参数 Schema 与调用计划。
 * 计算模块只按这里给出的计划读表；模型不拼查询、不做数字计算（E-02、E-25）。
 * 纯函数：planQuery() 不访问网络或磁盘；越权、未知查询、缺参数都返回明确错误。
 */
import { addDays, isValidDateString, todayInShanghai } from '../../core/time.js';
import {
  type AuthorizeResult,
  authorizeQuery,
  DOC_TABLE,
  operableSet,
  type RoleIndex,
  type RoleSpec,
  registeredNames,
} from './permissions.js';

export const QUERY_NAMES = [
  'topSales7d',
  'shopDailyRange',
  'platformProfitRange',
  'currentRestockList',
  'outOfStockSkc',
  'overstockSkc',
  'skcDetail',
  'taskList',
  'activitySummary',
  'docSearch',
] as const;

export type QueryName = (typeof QUERY_NAMES)[number];

/** 查询涉及的表：多维表格逻辑表名（与 config/roles.yaml 的 readableTables 同名）或 tasks / knowledgeBase。 */
export type QueryTable =
  | 'skcInventory'
  | 'focusSku'
  | 'shopDaily'
  | 'platformProfit'
  | 'salesStats'
  | 'restockList'
  | 'tasks'
  | 'activityLog'
  | 'weeklyArchive'
  | 'knowledgeBase';

export type QueryErrorCode =
  | 'role_unknown'
  | 'query_unknown'
  | 'query_denied'
  | 'missing_param'
  | 'bad_param';

export interface QueryParamIssue {
  param: string;
  expected: string;
  actual: string;
}

export type FilterOp = 'eq' | 'in' | 'gte' | 'lte';

export interface QueryFilter {
  table?: QueryTable;
  field: string;
  op: FilterOp;
  /** 字符串值以 "param:" 开头时表示“取补货参数里的同名项”，不写死阈值（E-07）。 */
  value: unknown;
}

export interface QueryWindow {
  from: string;
  to: string;
  asOf?: string;
}

export interface QueryPlanOk {
  ok: true;
  query: QueryName;
  role: string;
  tables: QueryTable[];
  filter: QueryFilter[];
  window?: QueryWindow;
  orderBy?: { field: string; direction: 'asc' | 'desc' };
  limit?: number;
  source?: string;
  params: Record<string, string | number>;
}

export interface QueryPlanFail {
  ok: false;
  query: string;
  role: string;
  error: { code: QueryErrorCode; message: string; issues?: QueryParamIssue[] };
  auth?: AuthorizeResult;
}

export type QueryPlan = QueryPlanOk | QueryPlanFail;

/** 参数 Schema 的单项描述（/roles/query 入口据此校验，E-11）。 */
export interface ParamField {
  name: string;
  type: 'date' | 'integer' | 'enum' | 'text';
  required: boolean;
  min?: number;
  max?: number;
  values?: readonly string[];
  fallback?: string;
}

export interface QueryDefinition {
  name: QueryName;
  label: string;
  tables: QueryTable[];
  params: ParamField[];
  description: string;
}

export const DEFAULT_DAYS = 7;
export const TOP_SALES_DEFAULT_LIMIT = 3;
export const LIST_DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 50;
/** 选文档份数上限、单次放进提示词的字数上限与作废前缀（F8-03、F8-05、F8-07）。 */
export const DOC_SELECT_LIMIT = 3;
export const DOC_CHAR_LIMIT = 20_000;
export const VOID_DOC_PREFIX = '【作废】';
export const OVERSTOCK_PARAM = 'overstockSellDays';

export const QUERY_DEFINITIONS: Record<QueryName, QueryDefinition> = {
  topSales7d: {
    name: 'topSales7d',
    label: '近 7 天销量排行',
    tables: ['salesStats', 'skcInventory'],
    params: [
      {
        name: 'limit',
        type: 'integer',
        required: false,
        min: 1,
        max: MAX_LIMIT,
        fallback: '默认 3 条',
      },
    ],
    description: '近 7 天（截至今天）付款销售量最高的 SKC，回答要写统计窗口与表名。',
  },
  shopDailyRange: {
    name: 'shopDailyRange',
    label: '指定日期范围的店铺日汇总',
    tables: ['shopDaily'],
    params: [
      { name: 'from', type: 'date', required: false, fallback: '默认 7 天前' },
      { name: 'to', type: 'date', required: false, fallback: '默认今天' },
    ],
    description: '店铺日汇总日期窗口内的订单、付款金额、退款。',
  },
  platformProfitRange: {
    name: 'platformProfitRange',
    label: '指定日期范围的平台利润',
    tables: ['platformProfit'],
    params: [
      { name: 'from', type: 'date', required: false, fallback: '默认 7 天前' },
      { name: 'to', type: 'date', required: false, fallback: '默认今天' },
    ],
    description: '平台利润账务日期窗口内的合计。',
  },
  currentRestockList: {
    name: 'currentRestockList',
    label: '当前补货清单',
    tables: ['restockList'],
    params: [
      {
        name: 'limit',
        type: 'integer',
        required: false,
        min: 1,
        max: MAX_LIMIT,
        fallback: '默认 10 条',
      },
    ],
    description: '当前快照下的补货清单（只读清单，不重新计算）。',
  },
  outOfStockSkc: {
    name: 'outOfStockSkc',
    label: '断货 SKC',
    tables: ['skcInventory', 'focusSku'],
    params: [
      {
        name: 'limit',
        type: 'integer',
        required: false,
        min: 1,
        max: MAX_LIMIT,
        fallback: '默认 10 条',
      },
    ],
    description: '平台可售库存为 0 的 SKC。',
  },
  overstockSkc: {
    name: 'overstockSkc',
    label: '积压 SKC',
    tables: ['skcInventory', 'focusSku'],
    params: [
      {
        name: 'limit',
        type: 'integer',
        required: false,
        min: 1,
        max: MAX_LIMIT,
        fallback: '默认 10 条',
      },
    ],
    description: '库存可售天数不低于阈值的 SKC；阈值取补货参数 overstockSellDays。',
  },
  skcDetail: {
    name: 'skcDetail',
    label: '某个 SKC 的库存详情',
    tables: ['skcInventory'],
    params: [{ name: 'skc', type: 'text', required: true }],
    description: '按 SKC 编号查该 SKC 下各 SKU 的库存与销量。',
  },
  taskList: {
    name: 'taskList',
    label: '任务清单',
    tables: ['tasks'],
    params: [
      {
        name: 'completed',
        type: 'enum',
        required: false,
        values: ['true', 'false', 'all'],
        fallback: '默认只列未完成',
      },
      { name: 'dueBefore', type: 'date', required: false, fallback: '默认不限截止日期' },
    ],
    description: '查飞书任务（M-05），按完成状态与截止日期过滤。',
  },
  activitySummary: {
    name: 'activitySummary',
    label: '活动记录汇总',
    tables: ['activityLog', 'weeklyArchive'],
    params: [
      { name: 'from', type: 'date', required: false, fallback: '默认 7 天前' },
      { name: 'to', type: 'date', required: false, fallback: '默认今天' },
    ],
    description: '按角色统计活动日志的成功与失败条数，可附周报归档。',
  },
  docSearch: {
    name: 'docSearch',
    label: '知识库检索',
    tables: [DOC_TABLE],
    params: [{ name: 'keyword', type: 'text', required: true }],
    description: '在知识库目录里找相关文档（过滤作废文档），回答必须带出处。',
  },
};

export interface PlanQueryOptions {
  /** “今天”的来源，测试可注入；缺省按北京时间。 */
  today?: string;
}

function issue(param: string, expected: string, actual: unknown): QueryParamIssue {
  return {
    param,
    expected,
    actual: typeof actual === 'string' ? actual : JSON.stringify(actual ?? null),
  };
}

function isQueryName(value: string): value is QueryName {
  return (QUERY_NAMES as readonly string[]).includes(value);
}

function fail(
  role: string,
  query: string,
  code: QueryErrorCode,
  message: string,
  extra: { issues?: QueryParamIssue[]; auth?: AuthorizeResult } = {},
): QueryPlanFail {
  const error: QueryPlanFail['error'] =
    extra.issues === undefined ? { code, message } : { code, message, issues: extra.issues };
  return {
    ok: false,
    role,
    query,
    error,
    ...(extra.auth === undefined ? {} : { auth: extra.auth }),
  };
}

interface ReadDate {
  value: string | undefined;
  error: QueryParamIssue | null;
}

function readDate(params: Record<string, unknown>, name: string): ReadDate {
  const raw = params[name];
  if (raw === undefined || raw === null || raw === '') {
    return { value: undefined, error: null };
  }
  if (typeof raw !== 'string' || !isValidDateString(raw)) {
    return { value: undefined, error: issue(name, 'YYYY-MM-DD', raw) };
  }
  return { value: raw, error: null };
}

function readLimit(
  params: Record<string, unknown>,
  fallback: number,
): { value: number; error: QueryParamIssue | null } {
  const raw = params['limit'];
  if (raw === undefined || raw === null || raw === '') {
    return { value: fallback, error: null };
  }
  const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    return { value: fallback, error: issue('limit', `1~${MAX_LIMIT} 的整数`, raw) };
  }
  return { value, error: null };
}

function readText(
  params: Record<string, unknown>,
  name: string,
): { value: string; missing: boolean; error: QueryParamIssue | null } {
  const raw = params[name];
  if (raw === undefined || raw === null) {
    return { value: '', missing: true, error: null };
  }
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { value: '', missing: false, error: issue(name, '非空文本', raw) };
  }
  return { value: raw.trim(), missing: false, error: null };
}

function rangeFor(
  params: Record<string, unknown>,
  today: string,
): { from: string; to: string; error: QueryParamIssue | null } {
  const start = readDate(params, 'from');
  const end = readDate(params, 'to');
  const error = start.error ?? end.error;
  if (error !== null) {
    return { from: '', to: '', error };
  }
  const to = end.value ?? today;
  const from = start.value ?? addDays(to, -(DEFAULT_DAYS - 1));
  if (from > to) {
    return { from, to, error: issue('from', `不晚于 ${to}`, from) };
  }
  return { from, to, error: null };
}

type BuildResult =
  | {
      ok: true;
      tables: QueryTable[];
      filter: QueryFilter[];
      window?: QueryWindow;
      orderBy?: { field: string; direction: 'asc' | 'desc' };
      limit?: number;
      source?: string;
      params: Record<string, string | number>;
    }
  | { ok: false; code: QueryErrorCode; message: string; issues?: QueryParamIssue[] };

function badParam(name: string, error: QueryParamIssue): BuildResult {
  return { ok: false, code: 'bad_param', message: `${name} 不合法`, issues: [error] };
}

function limitPlan(
  params: Record<string, unknown>,
  fallback: number,
): { limit: number; failure: BuildResult | null } {
  const limit = readLimit(params, fallback);
  if (limit.error !== null) {
    return { limit: fallback, failure: badParam('limit', limit.error) };
  }
  return { limit: limit.value, failure: null };
}

function buildPlan(query: QueryName, params: Record<string, unknown>, today: string): BuildResult {
  switch (query) {
    case 'topSales7d': {
      const { limit, failure } = limitPlan(params, TOP_SALES_DEFAULT_LIMIT);
      if (failure !== null) {
        return failure;
      }
      const from = addDays(today, -(DEFAULT_DAYS - 1));
      return {
        ok: true,
        tables: ['salesStats', 'skcInventory'],
        filter: [
          { table: 'salesStats', field: 'windowEnd', op: 'gte', value: from },
          { table: 'salesStats', field: 'windowEnd', op: 'lte', value: today },
        ],
        window: { from, to: today, asOf: today },
        orderBy: { field: 'paidUnits', direction: 'desc' },
        limit,
        params: { limit, days: DEFAULT_DAYS },
      };
    }
    case 'shopDailyRange':
    case 'platformProfitRange': {
      const range = rangeFor(params, today);
      if (range.error !== null) {
        return badParam('from', range.error);
      }
      const table: QueryTable = query === 'shopDailyRange' ? 'shopDaily' : 'platformProfit';
      const dateField = query === 'shopDailyRange' ? 'date' : 'accountingDate';
      return {
        ok: true,
        tables: [table],
        filter: [
          { table, field: dateField, op: 'gte', value: range.from },
          { table, field: dateField, op: 'lte', value: range.to },
        ],
        window: { from: range.from, to: range.to },
        params: { from: range.from, to: range.to },
      };
    }
    case 'activitySummary': {
      const range = rangeFor(params, today);
      if (range.error !== null) {
        return badParam('from', range.error);
      }
      return {
        ok: true,
        tables: ['activityLog', 'weeklyArchive'],
        filter: [
          { table: 'activityLog', field: 'date', op: 'gte', value: range.from },
          { table: 'activityLog', field: 'date', op: 'lte', value: range.to },
        ],
        window: { from: range.from, to: range.to },
        params: { from: range.from, to: range.to },
      };
    }
    case 'currentRestockList':
    case 'outOfStockSkc':
    case 'overstockSkc': {
      const { limit, failure } = limitPlan(params, LIST_DEFAULT_LIMIT);
      if (failure !== null) {
        return failure;
      }
      if (query === 'currentRestockList') {
        return {
          ok: true,
          tables: ['restockList'],
          filter: [{ table: 'restockList', field: 'status', op: 'eq', value: 'pending' }],
          orderBy: { field: 'suggestedQuantity', direction: 'desc' },
          limit,
          params: { limit },
        };
      }
      if (query === 'outOfStockSkc') {
        return {
          ok: true,
          tables: ['skcInventory', 'focusSku'],
          filter: [{ table: 'skcInventory', field: 'platformStock', op: 'eq', value: 0 }],
          orderBy: { field: 'sales7d', direction: 'desc' },
          limit,
          params: { limit },
        };
      }
      return {
        ok: true,
        tables: ['skcInventory', 'focusSku'],
        filter: [
          {
            table: 'skcInventory',
            field: 'stockSellDays',
            op: 'gte',
            value: `param:${OVERSTOCK_PARAM}`,
          },
        ],
        orderBy: { field: 'stockSellDays', direction: 'desc' },
        limit,
        params: { limit, thresholdParam: OVERSTOCK_PARAM },
      };
    }
    case 'skcDetail': {
      const skc = readText(params, 'skc');
      if (skc.missing) {
        return {
          ok: false,
          code: 'missing_param',
          message: 'skcDetail 需要 skc 参数',
          issues: [issue('skc', 'SKC 编号', null)],
        };
      }
      if (skc.error !== null) {
        return badParam('skc', skc.error);
      }
      return {
        ok: true,
        tables: ['skcInventory'],
        filter: [{ table: 'skcInventory', field: 'skc', op: 'eq', value: skc.value }],
        params: { skc: skc.value },
      };
    }
    case 'taskList': {
      const completedRaw = params['completed'];
      const completedNorm =
        completedRaw === undefined || completedRaw === null || completedRaw === ''
          ? 'false'
          : completedRaw === true
            ? 'true'
            : String(completedRaw).trim();
      if (completedNorm !== 'true' && completedNorm !== 'false' && completedNorm !== 'all') {
        return badParam('completed', issue('completed', 'true / false / all', completedRaw));
      }
      const due = readDate(params, 'dueBefore');
      if (due.error !== null) {
        return badParam('dueBefore', due.error);
      }
      const filter: QueryFilter[] =
        completedNorm === 'all'
          ? []
          : [{ table: 'tasks', field: 'completed', op: 'eq', value: completedNorm === 'true' }];
      if (due.value !== undefined) {
        filter.push({ table: 'tasks', field: 'due', op: 'lte', value: due.value });
      }
      return {
        ok: true,
        tables: ['tasks'],
        filter,
        orderBy: { field: 'due', direction: 'asc' },
        params: { completed: completedNorm },
      };
    }
    case 'docSearch': {
      const keyword = readText(params, 'keyword');
      if (keyword.missing) {
        return {
          ok: false,
          code: 'missing_param',
          message: 'docSearch 需要 keyword 参数',
          issues: [issue('keyword', '检索关键词', null)],
        };
      }
      if (keyword.error !== null) {
        return badParam('keyword', keyword.error);
      }
      return {
        ok: true,
        tables: [DOC_TABLE],
        filter: [{ table: DOC_TABLE, field: 'title', op: 'in', value: `not:${VOID_DOC_PREFIX}` }],
        limit: DOC_SELECT_LIMIT,
        source: 'knowledgeBase',
        params: {
          keyword: keyword.value,
          selectLimit: DOC_SELECT_LIMIT,
          charLimit: DOC_CHAR_LIMIT,
        },
      };
    }
  }
}

/**
 * 把模型输出的固定格式查询 `{query, params}` 变成调用计划（EP-F7-02、EP-F7-04）。
 * 判定顺序：角色未知 → 查询未知 → 越权 → 参数缺失 / 不合法；全部通过才给计划。
 */
export function planQuery(
  index: RoleIndex,
  request: { role: unknown; query: unknown; params?: unknown },
  options: PlanQueryOptions = {},
): QueryPlan {
  const roleId = typeof request.role === 'string' ? request.role.trim() : '';
  const queryId = typeof request.query === 'string' ? request.query.trim() : '';
  const role = index.get(roleId);
  if (role === undefined) {
    return fail(roleId, queryId, 'role_unknown', '未知角色，拒绝执行查询');
  }
  if (!isQueryName(queryId)) {
    return fail(
      roleId,
      queryId,
      'query_unknown',
      `未知查询：${queryId || '空'}；只能从预定义查询清单里选`,
    );
  }
  const auth = authorizeQuery(index, roleId, queryId, { queries: registeredNames(index, 'query') });
  if (!auth.allowed) {
    return fail(roleId, queryId, 'query_denied', `${role.name}无权使用查询 ${queryId}`, { auth });
  }
  const tables = operableSet(role, 'table');
  const missingTable = QUERY_DEFINITIONS[queryId].tables.find((table) => !tables.has(table));
  if (missingTable !== undefined) {
    return fail(roleId, queryId, 'query_denied', `${role.name}无权读取 ${missingTable}`);
  }
  const rawParams = request.params ?? {};
  if (typeof rawParams !== 'object' || rawParams === null || Array.isArray(rawParams)) {
    return fail(roleId, queryId, 'bad_param', 'params 必须是对象', {
      issues: [issue('params', '对象', rawParams)],
    });
  }
  const today = options.today ?? todayInShanghai();
  const built = buildPlan(queryId, rawParams as Record<string, unknown>, today);
  if (!built.ok) {
    return fail(
      roleId,
      queryId,
      built.code,
      built.message,
      built.issues === undefined ? {} : { issues: built.issues },
    );
  }
  return {
    ok: true,
    query: queryId,
    role: roleId,
    tables: built.tables,
    filter: built.filter,
    ...(built.window === undefined ? {} : { window: built.window }),
    ...(built.orderBy === undefined ? {} : { orderBy: built.orderBy }),
    ...(built.limit === undefined ? {} : { limit: built.limit }),
    ...(built.source === undefined ? {} : { source: built.source }),
    params: built.params,
  };
}

/** 角色可用的查询清单（/roles/config 返回给工作流，模型据此选查询；F7-07）。 */
export function queriesForRole(index: RoleIndex, roleId: string): QueryName[] {
  const role = index.get(roleId);
  if (role === undefined) {
    return [];
  }
  return [...role.queries].filter(isQueryName).sort();
}

/** 写给模型的查询说明（提示词里固定不变的一段，F7-11）。 */
export function describeQueries(queries: readonly QueryName[]): string {
  return queries.map((name) => `- ${name}：${QUERY_DEFINITIONS[name].description}`).join('\n');
}

/** 回答必须注明的“表 + 窗口”（F7-14）；没有窗口的查询返回空串。 */
export function windowLabel(plan: QueryPlanOk): string {
  if (plan.window === undefined) {
    return '';
  }
  const tables = plan.tables.join('、');
  return `${tables}，统计窗口 ${plan.window.from} 至 ${plan.window.to}`;
}

/** 角色注册表里写了但 QUERY_DEFINITIONS 没有的查询（配置拼错时测试报警，E-13）。 */
export function unknownRoleQueries(
  roles: readonly RoleSpec[],
): Array<{ role: string; query: string }> {
  const out: Array<{ role: string; query: string }> = [];
  for (const role of roles) {
    for (const query of role.allowedQueries) {
      if (!isQueryName(query)) {
        out.push({ role: role.id, query });
      }
    }
  }
  return out;
}
