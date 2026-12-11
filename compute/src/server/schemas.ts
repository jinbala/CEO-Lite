/** 计算模块 HTTP 接口的 zod 契约（X-01 ~ X-11、E-11）；与 docs/contracts/*.json 一一对应。 */
import { z } from 'zod';
import { isValidDateString } from '../core/time.js';

const dateString = z.string().refine(isValidDateString, { message: '日期必须是 YYYY-MM-DD' });

export const sourceSchema = z.enum(['auto', 'manual']);

/** 多维表格的逻辑表名；实际表 ID 来自环境变量 TABLE_<NAME>（config.tableIds 小写键）。 */
export const TABLE_KEYS = {
  productMaster: 'product_master',
  skcInventory: 'skc_inventory',
  focusSku: 'focus_sku',
  shopDaily: 'shop_daily',
  platformProfit: 'platform_profit',
  salesStats: 'sales_stats',
  activityLog: 'activity_log',
  importLog: 'import_log',
  modelUsage: 'model_usage',
  weeklyArchive: 'weekly_archive',
  restockParams: 'restock_params',
} as const;

/** 导入文件类型（config/file-schemas.json 的 id）→ 目标表逻辑名。 */
const TYPE_TABLE: Record<string, string> = {
  shopDaily: TABLE_KEYS.shopDaily,
  platformProfit: TABLE_KEYS.platformProfit,
  salesStats: TABLE_KEYS.salesStats,
  inventory: TABLE_KEYS.skcInventory,
};

export function tableKeyForType(typeId: string): string {
  return TYPE_TABLE[typeId] ?? typeId.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

export const importParseSchema = z.object({
  fileName: z.string().min(1),
  contentBase64: z.string().min(1),
  source: sourceSchema,
});

export const inventorySummarizeSchema = z
  .object({
    zipBase64: z.string().min(1).optional(),
    zipPath: z.string().min(1).optional(),
    source: sourceSchema,
  })
  .refine((value) => (value.zipBase64 === undefined) !== (value.zipPath === undefined), {
    message: 'zipBase64 与 zipPath 必须且只能提供一个',
    path: ['zipBase64'],
  });

export const restockCalcSchema = z.object({
  today: dateString,
  allowStale: z.boolean().optional(),
});

export const weeklyNumbersSchema = z
  .object({ from: dateString, to: dateString })
  .refine((value) => value.from <= value.to, {
    message: 'from 不得晚于 to',
    path: ['from'],
  });

const usageSchema = z.object({
  promptCacheHitTokens: z.number().int().nonnegative(),
  promptCacheMissTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

export const usageRecordSchema = z.object({
  usage: usageSchema,
  kind: z.enum(['chat', 'weekly', 'alert']),
  at: z
    .string()
    .min(1)
    .refine((value) => !Number.isNaN(Date.parse(value)), { message: '必须是 ISO 时间' }),
});

export const feishuTokenQuerySchema = z.object({ app: z.enum(['A', 'B', 'C', 'S']) });

const rowValue = z.union([z.string(), z.number(), z.null()]);
const rowSchema = z.record(z.string(), rowValue);

export const bitableReadSchema = z.object({
  table: z.string().min(1),
  keyFields: z.array(z.string().min(1)).optional(),
});

export const bitableUpsertSchema = z.object({
  table: z.string().min(1),
  rows: z.array(rowSchema).min(1),
  keyFields: z.array(z.string().min(1)).min(1),
});

export const bitableAppendSchema = z.object({
  table: z.string().min(1),
  rows: z.array(rowSchema).min(1),
});

const jsonValue = z.unknown().refine((value) => value !== undefined, { message: '必须提供 value' });

export const stateGetSchema = z.object({ key: z.string().min(1) });

export const statePutSchema = z.object({
  key: z.string().min(1),
  value: jsonValue,
  ttlSeconds: z.number().int().positive().optional(),
  expected: z.unknown().optional(),
});

export const stateDeleteSchema = z.object({ key: z.string().min(1) });

/** 只在 key 不存在时写入（事件去重用，F6-05）。 */
export const statePutIfAbsentSchema = z.object({
  key: z.string().min(1),
  value: jsonValue,
  ttlSeconds: z.number().int().positive().optional(),
});

/** 按前缀列出未过期条目（确认过期扫描用，M-07）。 */
export const stateListSchema = z.object({ prefix: z.string().min(1) });

/** 确认状态原子迁移（F6-13a）：pending → approved/rejected/expired。 */
export const confirmTransitionSchema = z.object({
  key: z.string().min(1),
  expected: z.literal('pending').optional(),
  next: z.enum(['approved', 'rejected', 'expired']),
  ttlSeconds: z.number().int().positive().optional(),
});

/** 周报文档生成（F5-04、F5-06）。 */
export const weeklyDocSchema = z.object({
  numbers: z.record(z.string(), z.unknown()),
  activity: z.array(z.record(z.string(), z.unknown())).optional(),
  missing: z.array(z.string()).optional(),
});

/** 统一告警入口（M-09、F9-06）。 */
export const alertSchema = z.object({
  code: z.string().min(1),
  title: z.string().min(1),
  detail: z.string().optional(),
  recovered: z.boolean().optional(),
});

/** 角色权限判定（F7-07~F7-09）。 */
export const roleAuthorizeSchema = z.object({
  role: z.string().min(1),
  type: z.enum(['query', 'action', 'table']),
  name: z.string().min(1),
});

/** 角色预定义查询（F7-07、F7-08）。 */
export const roleQuerySchema = z.object({
  role: z.string().min(1),
  query: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

/** 知识库目录（F8-03）。 */
export const docsCatalogSchema = z.object({
  spaceId: z.string().min(1).optional(),
});

/** 知识库全文读取（F8-02、F8-05）。 */
export const docsReadSchema = z.object({
  tokens: z.array(z.string().min(1)).min(1).max(3),
  question: z.string().optional(),
  maxChars: z.number().int().positive().max(200_000).optional(),
});

/** 模型调用前额度检查（F7-19、F7-20）。 */
export const usageCheckSchema = z.object({
  kind: z.enum(['chat', 'weekly', 'alert']),
});

/** 契约文件的必填字段（与 docs/contracts/*.json 的 required 一致）。 */
export const CONTRACT_REQUIRED: Record<string, string[]> = {
  'import-parse.schema.json': ['fileName', 'contentBase64', 'source'],
  'inventory-summarize.schema.json': ['source'],
  'restock-calc.schema.json': ['today'],
  'weekly-numbers.schema.json': ['from', 'to'],
  'usage-record.schema.json': ['usage', 'kind', 'at'],
  'feishu-token.schema.json': ['app'],
  'bitable.schema.json': ['table'],
  'state.schema.json': ['key'],
};

export interface ContractEntry {
  schema: z.ZodTypeAny;
  sample: unknown;
}

/** 每个契约文件对应的 zod schema 与最小合法样例，供契约一致性测试使用。 */
export const CONTRACT_SCHEMAS: Record<string, ContractEntry> = {
  'import-parse.schema.json': {
    schema: importParseSchema,
    sample: { fileName: '店铺日汇总_20261201.xlsx', contentBase64: 'AA==', source: 'manual' },
  },
  'inventory-summarize.schema.json': {
    schema: inventorySummarizeSchema,
    sample: { zipBase64: 'AA==', source: 'auto' },
  },
  'restock-calc.schema.json': {
    schema: restockCalcSchema,
    sample: { today: '2026-12-10' },
  },
  'weekly-numbers.schema.json': {
    schema: weeklyNumbersSchema,
    sample: { from: '2026-11-30', to: '2026-12-06' },
  },
  'usage-record.schema.json': {
    schema: usageRecordSchema,
    sample: {
      usage: { promptCacheHitTokens: 0, promptCacheMissTokens: 1000, outputTokens: 100 },
      kind: 'chat',
      at: '2026-12-10T02:00:00.000Z',
    },
  },
  'feishu-token.schema.json': { schema: feishuTokenQuerySchema, sample: { app: 'A' } },
  'bitable.schema.json': {
    schema: bitableUpsertSchema,
    sample: { table: 'shop_daily', rows: [{ date: '2026-12-01' }], keyFields: ['date'] },
  },
  'state.schema.json': {
    schema: statePutSchema,
    sample: { key: 'demo', value: { count: 1 }, ttlSeconds: 60 },
  },
};

export const BITABLE_VARIANTS: Array<{ name: string; required: string[] }> = [
  { name: 'read', required: ['table'] },
  { name: 'upsert', required: ['table', 'rows', 'keyFields'] },
  { name: 'append', required: ['table', 'rows'] },
];

export const STATE_VARIANTS: Array<{ name: string; required: string[] }> = [
  { name: 'get', required: ['key'] },
  { name: 'put', required: ['key', 'value'] },
  { name: 'delete', required: ['key'] },
  { name: 'putIfAbsent', required: ['key', 'value'] },
  { name: 'list', required: ['prefix'] },
];
