import { readFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import type { RestockParams } from './types.js';

const paramSchema = z.object({
  salesWindowDays: z.number().int().positive(),
  restockCycleDays: z.number().int().positive(),
  safetyDays: z.number().int().nonnegative(),
  hotSalesThreshold: z.number().int().nonnegative(),
  stableLowerBound: z.number().int().nonnegative(),
  observeLowerBound: z.number().int().nonnegative(),
  hotStockDays: z.number().int().nonnegative(),
  stableStockDays: z.number().int().nonnegative(),
  qualityRiskReviewCount: z.number().int().nonnegative(),
  qualityRiskRating: z.number().nonnegative(),
  qualityRiskReviewCountInclusive: z.boolean(),
  overstockSellDays: z.number().nonnegative(),
  newProductExemptDays: z.number().int().nonnegative(),
  growthCart7d: z.number().int().nonnegative(),
  growthCartRatio: z.number().nonnegative(),
  staleStockDays: z.number().int().positive(),
  maxMessageItems: z.number().int().positive(),
  restockTaskDeadline: z.string().regex(/^\d{2}:\d{2}$/),
});

export type FieldType = 'text' | 'number' | 'integer' | 'date';

export interface ColumnSpec {
  field: string;
  type: FieldType;
}

export interface FileTypeSpec {
  id: string;
  label: string;
  prefix: string;
  uniqueKey: string[];
  dateField?: string;
  columns: Record<string, ColumnSpec>;
  requiredFields: string[];
  dataCompletenessFields?: string[];
  skipRowWhen?: { field: string; equals: string };
  windowFromSheetName?: boolean;
}

export interface FileSchemas {
  types: FileTypeSpec[];
}

const roleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  app: z.enum(['A', 'B', 'C', 'S']),
  promptTemplate: z.string().min(1),
  readableTables: z.array(z.string()),
  allowedActions: z.array(z.string()),
  allowedQueries: z.array(z.string()),
});

export type RoleSpec = z.infer<typeof roleSchema>;

const rolesFileSchema = z.object({ roles: z.array(roleSchema).min(1) });

export interface FeishuAppCredentials {
  id: string;
  secret: string;
}

export interface AppEnv {
  nodeEnv: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  dataDir: string;
  computeHost: string;
  computePort: number;
  computeAuthToken: string;
  n8nBridgeWebhookUrl: string;
  n8nTimeoutMs: number;
  ownerOpenIds: string[];
  /** S 应用下的用户 open_id；与 A 应用的 open_id 不通用（F3/F4/F5/F9）。 */
  ownerOpenIdS: string;
  /** 补货群 chat_id（F3-14）。 */
  restockChatId: string;
  /** “今日待办”清单 GUID（F1-02）。 */
  taskListGuid: string;
  /** 知识库 space_id（F8-01）。 */
  knowledgeSpaceId: string;
  /** 租户文档域名，用于出处链接（F8-03）。 */
  feishuDocBaseUrl: string;
  feishuApps: Record<'A' | 'B' | 'C' | 'S', FeishuAppCredentials>;
  bitableAppToken: string;
  tableIds: Record<string, string>;
  alertWebhookUrl: string;
}

export interface AppConfig {
  configDir: string;
  env: AppEnv;
  params: RestockParams;
  paramVersion: string;
  fileSchemas: FileSchemas;
  roles: RoleSpec[];
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

function optional(value: string | undefined): string {
  return value?.trim() ?? '';
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const apps = (['A', 'B', 'C', 'S'] as const).reduce(
    (accumulator, key) => {
      accumulator[key] = {
        id: optional(source[`FEISHU_APP_${key}_ID`]),
        secret: optional(source[`FEISHU_APP_${key}_SECRET`]),
      };
      return accumulator;
    },
    {} as Record<'A' | 'B' | 'C' | 'S', FeishuAppCredentials>,
  );

  const logLevelRaw = optional(source['LOG_LEVEL']) || 'info';
  const logLevel = (['debug', 'info', 'warn', 'error'] as const).includes(
    logLevelRaw as 'debug' | 'info' | 'warn' | 'error',
  )
    ? (logLevelRaw as 'debug' | 'info' | 'warn' | 'error')
    : 'info';

  return {
    nodeEnv: optional(source['NODE_ENV']) || 'development',
    logLevel,
    dataDir: optional(source['DATA_DIR']) || path.join(process.cwd(), 'data'),
    computeHost: optional(source['COMPUTE_HOST']) || '127.0.0.1',
    computePort: Number(optional(source['COMPUTE_PORT']) || '8790'),
    computeAuthToken: optional(source['COMPUTE_AUTH_TOKEN']),
    n8nBridgeWebhookUrl: optional(source['N8N_BRIDGE_WEBHOOK_URL']),
    n8nTimeoutMs: Number(optional(source['N8N_TIMEOUT_MS']) || '5000'),
    ownerOpenIds: optional(source['OWNER_OPEN_IDS'])
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0),
    ownerOpenIdS: optional(source['OWNER_OPEN_ID_S']),
    restockChatId: optional(source['RESTOCK_CHAT_ID']),
    taskListGuid: optional(source['TASK_LIST_GUID']),
    knowledgeSpaceId: optional(source['KNOWLEDGE_SPACE_ID']),
    feishuDocBaseUrl: optional(source['FEISHU_DOC_BASE_URL']) || 'https://feishu.cn',
    feishuApps: apps,
    bitableAppToken: optional(source['BITABLE_APP_TOKEN']),
    tableIds: Object.fromEntries(
      Object.entries(source)
        .filter(([key]) => key.startsWith('TABLE_'))
        .map(([key, value]) => [key.slice(6).toLowerCase(), optional(value)]),
    ),
    alertWebhookUrl: optional(source['ALERT_WEBHOOK_URL']),
  };
}

export function loadConfig(
  options: { configDir?: string; env?: NodeJS.ProcessEnv; paramsOverrideFile?: string } = {},
): AppConfig {
  const configDir =
    options.configDir ?? process.env['CONFIG_DIR'] ?? path.join(process.cwd(), 'config');
  const rawParams = readJson<{ values: unknown }>(path.join(configDir, 'params.default.json'));
  const overrideFile = options.paramsOverrideFile ?? path.join(configDir, 'params.local.json');
  let override: Record<string, unknown> = {};
  try {
    override = readJson<Record<string, unknown>>(overrideFile);
  } catch {
    override = {};
  }
  const merged = {
    ...(rawParams.values as Record<string, unknown>),
    ...override,
  };
  const params = paramSchema.parse(merged) as RestockParams;
  const fileSchemas = readJson<FileSchemas>(path.join(configDir, 'file-schemas.json'));
  const rolesPath = path.join(configDir, 'roles.yaml');
  let roles: RoleSpec[] = [];
  try {
    roles = rolesFileSchema.parse(YAML.parse(readFileSync(rolesPath, 'utf8'))).roles;
  } catch {
    roles = [];
  }
  return {
    configDir,
    env: loadEnv(options.env),
    params,
    paramVersion: simpleHash(JSON.stringify(params)),
    fileSchemas,
    roles,
  };
}

/** 参数版本：参数一改，写表的“参数版本”列就变，用户能看出算的是哪一版（F2-14）。 */
export function simpleHash(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

let cached: AppConfig | undefined;

export function getConfig(): AppConfig {
  cached ??= loadConfig();
  return cached;
}

export function resetConfigCache(): void {
  cached = undefined;
}
