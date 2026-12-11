/** X-01 ~ X-11 的本机 HTTP 服务：Node 内置 http、Bearer 口令、zod 入口校验（G-03、E-11）。 */
import { timingSafeEqual } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { z } from 'zod';
import type { AppConfig, ColumnSpec } from '../core/config.js';
import { AppError, toAppError } from '../core/errors.js';
import type { DocBlock, DocsClient } from '../core/feishu/docs.js';
import type { BitableRecord } from '../core/feishu/bitable.js';
import { type Logger, summarizeText } from '../core/logger.js';
import type { KvStore } from '../core/state/store.js';
import { addDays, dateRange, todayInShanghai } from '../core/time.js';
import type {
  FieldValue,
  ModelPricing,
  ParsedRow,
  ProductMasterEntry,
  SalesBand,
  SkcSnapshot,
  ValidationReport,
} from '../core/types.js';
import { parseImportFile } from '../modules/import/index.js';
import { shouldOverwrite } from '../modules/import/protect.js';
import { type InventoryParseResult, parseInventoryZip } from '../modules/inventory/index.js';
import { calculateRestock, paramsFromRows } from '../modules/restock/index.js';
import { evaluateUsage, type UsageKind, type UsageState } from '../modules/usage/index.js';
import { rollover } from '../modules/usage/limits.js';
import { transitionConfirm } from '../modules/confirm/transition.js';
import { buildCitations, isObsoleteTitle, truncateDocs } from '../modules/docs/select.js';
import { authorize, buildRoleIndex } from '../modules/roles/permissions.js';
import { planQuery, type QueryFilter, type QueryPlanOk } from '../modules/roles/query.js';
import { renderWeeklyDoc } from '../modules/weekly/template.js';
import type { WeeklyNumbers } from '../modules/weekly/types.js';
import {
  type WeeklyActivityRow,
  type WeeklyPlatformProfitRow,
  type WeeklyShopDailyRow,
  type WeeklySkcRow,
  weeklyNumbers,
} from '../modules/weekly/index.js';
import {
  alertSchema,
  bitableAppendSchema,
  bitableReadSchema,
  bitableUpsertSchema,
  confirmTransitionSchema,
  docsCatalogSchema,
  docsReadSchema,
  feishuTokenQuerySchema,
  importParseSchema,
  inventorySummarizeSchema,
  restockCalcSchema,
  roleAuthorizeSchema,
  roleQuerySchema,
  usageCheckSchema,
  stateDeleteSchema,
  stateGetSchema,
  stateListSchema,
  statePutIfAbsentSchema,
  statePutSchema,
  TABLE_KEYS,
  tableKeyForType,
  usageRecordSchema,
  weeklyDocSchema,
  weeklyNumbersSchema,
} from './schemas.js';

export const SNAPSHOT_KEY = 'inventory.currentSnapshotId';
export const SNAPSHOT_DATE_KEY = 'inventory.snapshotDate';
export const USAGE_STATE_KEY = 'usage.state';
export const MAX_BODY_BYTES = 32 * 1024 * 1024;

const DEFAULT_PRICING: ModelPricing = {
  hitInputPerMillion: 0.04,
  missInputPerMillion: 2,
  outputPerMillion: 8,
  offPeakMultiplier: 0.5,
  peakWindows: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
};

const DEFAULT_LIMITS = { dailyLimit: 150, warnBudget: 80, pauseBudget: 100 };

/** 表格客户端的最小接口；真实的 BitableClient 结构上满足它。 */
export interface TableClient {
  readAll(tableId: string): Promise<BitableRecord[]>;
  batchCreate(
    tableId: string,
    rows: Array<Record<string, FieldValue | undefined>>,
  ): Promise<number>;
  batchUpdate(
    tableId: string,
    rows: Array<{ recordId: string; fields: Record<string, FieldValue | undefined> }>,
  ): Promise<number>;
  batchDelete(tableId: string, recordIds: string[]): Promise<number>;
  upsert(
    tableId: string,
    rows: Array<Record<string, FieldValue | undefined>>,
    keyFields: string[],
  ): Promise<{ created: number; updated: number }>;
}

export interface TokenProvider {
  get(
    app: 'A' | 'B' | 'C' | 'S',
    credentials: { appId: string; appSecret: string },
  ): Promise<string>;
}

export interface SnapshotSaver {
  save(table: string, records: unknown[]): Promise<string>;
}

/** 导入解析结果，与 parseImportFile 的返回结构一致。 */
export interface ImportParseResult {
  ok: boolean;
  typeId: string | null;
  exportDate: string | null;
  rows: ParsedRow[];
  report: ValidationReport;
  contentHash: string;
}

export interface ServerDeps {
  config: AppConfig;
  store: KvStore;
  tokenCache: TokenProvider;
  bitableFor: (tableId: string) => TableClient;
  snapshotStore: SnapshotSaver;
  clock: () => Date;
  logger: Logger;
  version?: string;
  pricing?: ModelPricing;
  limits?: { dailyLimit: number; warnBudget: number; pauseBudget: number };
  parseImport?: (
    input: { fileName: string; buffer: Buffer },
    options: { config: AppConfig; today: string },
  ) => Promise<ImportParseResult>;
  parseInventory?: (
    zipPath: string,
    options: { today: string; salesWindowDays: number },
  ) => Promise<InventoryParseResult>;
  /** F8 知识库读取/周报文档创建；未配置时相关路由返回 502。 */
  docsClient?: DocsClient;
  /** F9 统一告警：由 S 应用发用户单聊。 */
  sendMessage?: (input: {
    app: 'A' | 'B' | 'C' | 'S';
    receiveId: string;
    receiveIdType: 'open_id' | 'chat_id';
    text: string;
  }) => Promise<{ messageId?: string }>;
}

export interface App {
  server: Server;
  close: () => Promise<void>;
}

const STATUS: Record<string, number> = {
  bad_request: 400,
  unauthorized: 401,
  not_found: 404,
  conflict: 409,
  validation_failed: 422,
  upstream_failed: 502,
  internal: 500,
};

export function createApp(deps: ServerDeps): App {
  const authToken = deps.config.env.computeAuthToken.trim();
  if (authToken === '') {
    // G-03：没有口令就拒绝启动，绝不放行。
    throw new Error('COMPUTE_AUTH_TOKEN 未配置：计算模块拒绝启动（G-03）');
  }
  const pricing = deps.pricing ?? DEFAULT_PRICING;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const parseImport = deps.parseImport ?? parseImportFile;
  const parseInventory = deps.parseInventory ?? parseInventoryZip;

  function tableIdFor(key: string): string {
    const id = deps.config.env.tableIds[key];
    if (id === undefined || id.trim() === '') {
      throw new AppError('bad_request', `缺少表 ID：TABLE_${key.toUpperCase()}（${key}）`);
    }
    return id;
  }

  function isAuthorized(header: string | undefined): boolean {
    const prefix = 'Bearer ';
    if (header === undefined || !header.startsWith(prefix)) {
      return false;
    }
    const actual = Buffer.from(header.slice(prefix.length), 'utf8');
    const expected = Buffer.from(authToken, 'utf8');
    if (actual.length !== expected.length) {
      return false;
    }
    return timingSafeEqual(actual, expected);
  }

  function parseWith<T>(schema: z.ZodType<T>, raw: unknown): T {
    const result = schema.safeParse(raw);
    if (!result.success) {
      const fields = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      throw new AppError('bad_request', '请求参数校验失败', { details: { fields } });
    }
    return result.data;
  }

  async function jsonBody(request: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        throw new AppError('bad_request', '请求体超过 32 MiB 上限');
      }
      chunks.push(buffer);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    // 只记长度与摘要，不记正文（E-24、G-05）。
    deps.logger.debug({ event: 'server.body', ...summarizeText(text) });
    if (text.trim() === '') {
      throw new AppError('bad_request', '请求体为空');
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AppError('bad_request', '请求体不是合法 JSON');
    }
  }

  async function appendImportRecord(
    logTableId: string,
    record: {
      fileName: string;
      label: string;
      source: 'auto' | 'manual';
      rows: number;
      created: number;
      updated: number;
      result: '成功' | '失败' | '跳过';
      note: string;
    },
  ): Promise<void> {
    await deps.bitableFor(logTableId).batchCreate(logTableId, [
      {
        时间: deps.clock().toISOString(),
        文件名: record.fileName,
        类型: record.label,
        来源: record.source === 'auto' ? '自动' : '手动',
        行数: record.rows,
        新增: record.created,
        覆盖: record.updated,
        结果: record.result,
        说明: record.note,
      },
    ]);
  }

  async function handleImport(raw: unknown): Promise<unknown> {
    const input = parseWith(importParseSchema, raw);
    const importLogId = tableIdFor(TABLE_KEYS.importLog);
    const buffer = Buffer.from(input.contentBase64, 'base64');
    if (buffer.length === 0) {
      throw new AppError('bad_request', 'contentBase64 不是有效的 Base64 内容');
    }
    const parsed = await parseImport(
      { fileName: input.fileName, buffer },
      { config: deps.config, today: todayInShanghai(deps.clock()) },
    );
    const issues = parsed.report.issues;
    if (!parsed.ok || parsed.typeId === null) {
      await appendImportRecord(importLogId, {
        fileName: input.fileName,
        label: parsed.typeId ?? '未知类型',
        source: input.source,
        rows: parsed.rows.length,
        created: 0,
        updated: 0,
        result: '失败',
        note: issues
          .map((issue) => issue.message)
          .slice(0, 5)
          .join('；'),
      });
      return {
        ok: false,
        typeId: parsed.typeId,
        rows: parsed.rows.length,
        created: 0,
        updated: 0,
        issues,
      };
    }
    const spec = deps.config.fileSchemas.types.find((type) => type.id === parsed.typeId);
    if (spec === undefined) {
      throw new AppError('bad_request', `文件类型未在配置中注册：${parsed.typeId}`);
    }
    const tableId = tableIdFor(tableKeyForType(parsed.typeId));
    const duplicateKey = `import.hash.${parsed.contentHash}`;
    if ((await deps.store.get(duplicateKey)) !== null) {
      await appendImportRecord(importLogId, {
        fileName: input.fileName,
        label: spec.label,
        source: input.source,
        rows: parsed.rows.length,
        created: 0,
        updated: 0,
        result: '跳过',
        note: '重复文件',
      });
      return {
        ok: true,
        typeId: parsed.typeId,
        rows: parsed.rows.length,
        created: 0,
        updated: 0,
        issues: [...issues, { code: 'duplicate_file', message: '重复文件，已跳过' }],
      };
    }
    const client = deps.bitableFor(tableId);
    // G-10/EP-F2-09：普通导入覆盖前先保存旧表快照。
    await deps.snapshotStore.save('T-04', await client.readAll(tableId));
    // F2-11：按唯一键记录已写入的导出日期，旧导出不得覆盖新导出。
    const exportDatesKey = `import.exportDate.${parsed.typeId}`;
    const exportDatesEntry = await deps.store.get<Record<string, string>>(exportDatesKey);
    const exportDates = exportDatesEntry?.value ?? {};
    const rowsToWrite = [];
    let skippedByDate = 0;
    for (const row of parsed.rows) {
      const key = spec.uniqueKey
        .map((field) => String((row as Record<string, unknown>)[field] ?? ''))
        .join('|');
      const existing = exportDates[key] ?? null;
      if (!shouldOverwrite(existing, parsed.exportDate)) {
        skippedByDate += 1;
        continue;
      }
      rowsToWrite.push(row);
      if (parsed.exportDate !== null) {
        exportDates[key] = parsed.exportDate;
      }
    }
    const { created, updated } =
      rowsToWrite.length === 0
        ? { created: 0, updated: 0 }
        : await client.upsert(
            tableId,
            rowsToColumns(rowsToWrite, spec.columns),
            spec.uniqueKey.map((field) => columnOf(spec.columns, field)),
          );
    if (rowsToWrite.length > 0) {
      await deps.store.put(exportDatesKey, exportDates);
    }
    await deps.store.put(duplicateKey, { hash: parsed.contentHash });
    const skippedNote = skippedByDate > 0 ? `；已有更新数据，跳过 ${skippedByDate} 行` : '';
    await appendImportRecord(importLogId, {
      fileName: input.fileName,
      label: spec.label,
      source: input.source,
      rows: parsed.rows.length,
      created,
      updated,
      result: rowsToWrite.length === 0 ? '跳过' : '成功',
      note: `${spec.label}：${parsed.rows.length} 行，新增 ${created}，覆盖 ${updated}${skippedNote}`,
    });
    return {
      ok: true,
      typeId: parsed.typeId,
      rows: parsed.rows.length,
      created,
      updated,
      issues: [
        ...issues,
        ...(skippedByDate > 0
          ? [{ code: 'stale_export', message: `已有更新数据，跳过 ${skippedByDate} 行` }]
          : []),
      ],
    };
  }

  async function handleInventory(raw: unknown): Promise<unknown> {
    const input = parseWith(inventorySummarizeSchema, raw);
    const inventoryId = tableIdFor(TABLE_KEYS.skcInventory);
    const focusId = tableIdFor(TABLE_KEYS.focusSku);
    const importLogId = tableIdFor(TABLE_KEYS.importLog);
    const options = {
      today: todayInShanghai(deps.clock()),
      salesWindowDays: deps.config.params.salesWindowDays,
    };
    let result: InventoryParseResult;
    if (input.zipBase64 !== undefined) {
      const directory = await mkdtemp(path.join(os.tmpdir(), 'ceo-lite-inventory-'));
      try {
        const zipPath = path.join(directory, 'inventory.zip');
        await writeFile(zipPath, Buffer.from(input.zipBase64, 'base64'));
        result = await parseInventory(zipPath, options);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    } else {
      result = await parseInventory(input.zipPath ?? '', options);
    }
    if (!result.report.ok) {
      await appendImportRecord(importLogId, {
        fileName: '库存全量（ZIP）',
        label: '全量库存',
        source: input.source,
        rows: result.aggregates.length,
        created: 0,
        updated: 0,
        result: '失败',
        note: result.report.issues
          .map((issue) => issue.message)
          .slice(0, 5)
          .join('；'),
      });
      return {
        ok: false,
        snapshotDate: result.snapshotDate,
        rows: result.aggregates.length,
        issues: result.report.issues,
      };
    }
    const inventoryClient = deps.bitableFor(inventoryId);
    const focusClient = deps.bitableFor(focusId);
    const oldInventory = await inventoryClient.readAll(inventoryId);
    const oldFocus = await focusClient.readAll(focusId);
    // G-10：先保存旧快照，再动表。
    await deps.snapshotStore.save('T-02', oldInventory);
    await deps.snapshotStore.save('T-03', oldFocus);
    // F2-18：商品主数据里没有的 SKC 自动补一行（T-01）。
    const masterId = tableIdFor(TABLE_KEYS.productMaster);
    const masterClient = deps.bitableFor(masterId);
    const masterRows = await masterClient.readAll(masterId);
    const knownSkc = new Set(masterRows.map((row) => strField(row, 'SKC')));
    const newMaster = new Map<string, Record<string, FieldValue | undefined>>();
    for (const aggregate of result.aggregates) {
      if (knownSkc.has(aggregate.skc) || newMaster.has(aggregate.skc)) {
        continue;
      }
      newMaster.set(aggregate.skc, {
        SKC: aggregate.skc,
        SKC货号: aggregate.skcCode ?? '',
        产品名称: aggregate.productName ?? '',
      });
    }
    if (newMaster.size > 0) {
      await masterClient.batchCreate(masterId, [...newMaster.values()]);
    }
    const now = deps.clock();
    const snapshotId = `snap-${now.getTime().toString(36)}`;
    // T-02/T-03 的列名用中文（第 5 节），与读回时 strField/numField 用的列名一致。
    const inventoryRows = result.aggregates.map((aggregate) => ({
      SKC: aggregate.skc,
      SKC货号: aggregate.skcCode,
      产品名称: aggregate.productName,
      店铺: aggregate.shop,
      平台库存: aggregate.platformStock,
      '7天销量合计': aggregate.sales7d,
      '30天销量合计': aggregate.sales30d,
      日均销量: aggregate.dailySales,
      可售天数: aggregate.sellableDays,
      缺货数量合计: aggregate.outOfStockQty,
      平台建议备货量合计: aggregate.platformSuggestedStock,
      评分: aggregate.rating,
      评论数: aggregate.reviewCount,
      上架天数: aggregate.listedDays,
      '7日加购数': aggregate.cart7d,
      累计加购数: aggregate.cartTotal,
      数据不全: aggregate.dataComplete ? '否' : '是',
      缺失字段: aggregate.missingFields.join('、'),
      SKU数: aggregate.skuCount,
      快照ID: snapshotId,
      快照日期: result.snapshotDate,
      计算时间: now.toISOString(),
      参数版本: deps.config.paramVersion,
    }));
    const focusRows = result.focusRows.map((row) => ({
      'SKU ID': row.skuId,
      SKC: row.skc,
      原因: row.reason,
      可用: row.available,
      '7天销量': row.sales7d,
      快照日期: row.snapshotDate,
      快照ID: snapshotId,
    }));
    // 先写新行 → 切换当前快照 → 再删旧行；中途失败时 currentSnapshotId 不变（F2-14）。
    await inventoryClient.batchCreate(inventoryId, inventoryRows);
    await focusClient.batchCreate(focusId, focusRows);
    await deps.store.put(SNAPSHOT_KEY, snapshotId);
    await deps.store.put(SNAPSHOT_DATE_KEY, result.snapshotDate);
    if (oldInventory.length > 0) {
      await inventoryClient.batchDelete(
        inventoryId,
        oldInventory.map((record) => record.recordId),
      );
    }
    if (oldFocus.length > 0) {
      await focusClient.batchDelete(
        focusId,
        oldFocus.map((record) => record.recordId),
      );
    }
    await appendImportRecord(importLogId, {
      fileName: '库存全量（ZIP）',
      label: '全量库存',
      source: input.source,
      rows: inventoryRows.length,
      created: inventoryRows.length,
      updated: 0,
      result: '成功',
      note: `快照 ${snapshotId}，SKU ${result.skuCount}，SKC ${result.skcCount}`,
    });
    return {
      ok: true,
      snapshotId,
      snapshotDate: result.snapshotDate,
      skuCount: result.skuCount,
      skcCount: result.skcCount,
      focusCount: focusRows.length,
      rows: inventoryRows.length,
      issues: result.report.issues,
    };
  }

  async function handleRestock(raw: unknown): Promise<unknown> {
    const input = parseWith(restockCalcSchema, raw);
    const inventoryId = tableIdFor(TABLE_KEYS.skcInventory);
    const masterId = tableIdFor(TABLE_KEYS.productMaster);
    const paramsId = tableIdFor(TABLE_KEYS.restockParams);
    const [inventoryRows, masterRows, paramRows] = await Promise.all([
      deps.bitableFor(inventoryId).readAll(inventoryId),
      deps.bitableFor(masterId).readAll(masterId),
      deps.bitableFor(paramsId).readAll(paramsId),
    ]);
    const params = paramsFromRows(
      paramRows.map((row) => ({
        name: strField(row, '参数名'),
        value: strField(row, '值'),
      })),
      deps.config.params,
    );
    const storedDate = await deps.store.get<string>(SNAPSHOT_DATE_KEY);
    const snapshotDate = storedDate?.value ?? latestSnapshotDate(inventoryRows);
    if (snapshotDate === null || snapshotDate === '') {
      return { expired: true, snapshotDate: null, items: [], incomplete: [], allItems: [] };
    }
    // allowStale 仅供人工排查：把“今天”钉在快照日期上，跳过过期判定。
    const today = input.allowStale === true ? snapshotDate : input.today;
    // F2-14/F3-01：所有读方只读当前快照编号的行；没有编号时兼容旧数据。
    const storedSnapshot = await deps.store.get<string>(SNAPSHOT_KEY);
    const currentRows = storedSnapshot?.value
      ? inventoryRows.filter((row) => strField(row, '快照ID') === storedSnapshot.value)
      : inventoryRows;
    return calculateRestock({
      snapshotDate,
      today,
      items: currentRows.map(toSkcSnapshot),
      master: masterRows.map(toMasterEntry),
      params,
      paramVersion: deps.config.paramVersion,
    });
  }

  async function handleWeekly(raw: unknown): Promise<unknown> {
    const input = parseWith(weeklyNumbersSchema, raw);
    const shopId = tableIdFor(TABLE_KEYS.shopDaily);
    const profitId = tableIdFor(TABLE_KEYS.platformProfit);
    const activityId = tableIdFor(TABLE_KEYS.activityLog);
    const skcId = tableIdFor(TABLE_KEYS.skcInventory);
    const [shopRows, profitRows, activityRows, skcRows] = await Promise.all([
      deps.bitableFor(shopId).readAll(shopId),
      deps.bitableFor(profitId).readAll(profitId),
      deps.bitableFor(activityId).readAll(activityId),
      deps.bitableFor(skcId).readAll(skcId),
    ]);
    const inRange = new Set(dateRange(input.from, input.to));
    const previousRange = new Set(dateRange(addDays(input.from, -7), addDays(input.from, -1)));
    const shopDaily: WeeklyShopDailyRow[] = shopRows
      .filter((row) => inRange.has(strField(row, '日期')))
      .map((row) => ({
        date: strField(row, '日期'),
        orders: numField(row, '订单量'),
        paidAmount: numField(row, '付款总金额'),
        refundAmount: numField(row, '退款金额'),
      }));
    const platformProfit: WeeklyPlatformProfitRow[] = profitRows
      .filter((row) => inRange.has(strField(row, '账务日期')))
      .map((row) => ({
        accountingDate: strField(row, '账务日期'),
        profit: numField(row, '利润'),
      }));
    const skcSnapshot: WeeklySkcRow[] = skcRows.map((row) => ({
      band: bandOf(strField(row, '销量档位')),
      outOfStock:
        strField(row, '标记').includes('断货') || (numField(row, '缺货数量合计') ?? 0) > 0,
    }));
    const activity = activityRows
      .map((row) => ({
        date: strField(row, '时间').slice(0, 10),
        role: strField(row, '角色'),
        action: strField(row, '动作'),
        result: activityResult(strField(row, '结果')),
      }))
      .filter(
        (
          row,
        ): row is {
          date: string;
          role: string;
          action: string;
          result: WeeklyActivityRow['result'];
        } => inRange.has(row.date) && row.result !== null,
      );
    const completed = activity.filter(
      (row) => row.result === '成功' && row.action.includes('完成任务'),
    ).length;
    const createdTasks = activity.filter(
      (row) => row.result === '成功' && row.action.includes('创建任务'),
    ).length;
    const previousShop = shopRows.filter((row) => previousRange.has(strField(row, '日期')));
    return weeklyNumbers({
      from: input.from,
      to: input.to,
      shopDaily,
      platformProfit,
      skcSnapshot,
      restockReminderCount: activity.filter(
        (row) => row.result === '成功' && row.action.includes('补货'),
      ).length,
      tasks: { completed, open: Math.max(0, createdTasks - completed) },
      activity: activity.map((row) => ({ date: row.date, role: row.role, result: row.result })),
      previous: {
        orders: sumOf(previousShop, '订单量'),
        paidAmount: sumOf(previousShop, '付款总金额'),
        refundAmount: sumOf(previousShop, '退款金额'),
      },
    });
  }

  async function handleUsage(raw: unknown): Promise<unknown> {
    const input = parseWith(usageRecordSchema, raw);
    const usageTableId = tableIdFor(TABLE_KEYS.modelUsage);
    const at = new Date(input.at);
    const stored = await deps.store.get<UsageState>(USAGE_STATE_KEY);
    const state: UsageState = stored?.value ?? {
      day: '',
      dailyCount: 0,
      month: '',
      monthlyCost: 0,
    };
    const { decision, nextState } = evaluateUsage({
      usage: input.usage,
      pricing,
      at,
      state,
      dailyLimit: limits.dailyLimit,
      warnBudget: limits.warnBudget,
      pauseBudget: limits.pauseBudget,
      kind: input.kind as UsageKind,
    });
    await deps.store.put(USAGE_STATE_KEY, nextState);
    if (decision.allowed) {
      // T-09 只追加真实发生的调用（F7-18）。
      await deps.bitableFor(usageTableId).batchCreate(usageTableId, [
        {
          时间: at.toISOString(),
          角色或流程: input.kind,
          输入命中token: input.usage.promptCacheHitTokens,
          输入未命中token: input.usage.promptCacheMissTokens,
          输出token: input.usage.outputTokens,
          估算费用: decision.cost,
        },
      ]);
    }
    return { decision, nextState };
  }

  async function handleFeishuToken(appRaw: string): Promise<unknown> {
    const input = parseWith(feishuTokenQuerySchema, { app: appRaw });
    const credentials = deps.config.env.feishuApps[input.app];
    const token = await deps.tokenCache.get(input.app, {
      appId: credentials.id,
      appSecret: credentials.secret,
    });
    return { app: input.app, token };
  }

  async function handleBitableRead(raw: unknown): Promise<unknown> {
    const input = parseWith(bitableReadSchema, raw);
    const tableId = tableIdFor(input.table);
    const records = await deps.bitableFor(tableId).readAll(tableId);
    return { table: input.table, records };
  }

  async function handleBitableUpsert(raw: unknown): Promise<unknown> {
    const input = parseWith(bitableUpsertSchema, raw);
    const tableId = tableIdFor(input.table);
    const result = await deps.bitableFor(tableId).upsert(tableId, input.rows, input.keyFields);
    return { table: input.table, created: result.created, updated: result.updated };
  }

  async function handleBitableAppend(raw: unknown): Promise<unknown> {
    const input = parseWith(bitableAppendSchema, raw);
    const tableId = tableIdFor(input.table);
    const created = await deps.bitableFor(tableId).batchCreate(tableId, input.rows);
    return { table: input.table, created };
  }

  async function handleStateGet(raw: unknown): Promise<unknown> {
    const input = parseWith(stateGetSchema, raw);
    const entry = await deps.store.get(input.key);
    if (entry === null) {
      throw new AppError('not_found', `状态不存在：${input.key}`);
    }
    return {
      key: input.key,
      found: true,
      value: entry.value,
      expiresAt: entry.expiresAt,
      updatedAt: entry.updatedAt,
    };
  }

  async function handleStatePut(raw: unknown): Promise<unknown> {
    const input = parseWith(statePutSchema, raw);
    if (input.expected !== undefined) {
      const swapped = await deps.store.compareAndSwap(
        input.key,
        input.expected,
        input.value,
        input.ttlSeconds,
      );
      if (!swapped) {
        throw new AppError('conflict', `状态 ${input.key} 已被其他写入修改`);
      }
      return { key: input.key, ok: true };
    }
    await deps.store.put(input.key, input.value, input.ttlSeconds);
    return { key: input.key, ok: true };
  }

  async function handleStateDelete(raw: unknown): Promise<unknown> {
    const input = parseWith(stateDeleteSchema, raw);
    const deleted = await deps.store.delete(input.key);
    return { key: input.key, deleted };
  }

  /** 事件去重：只有第一次写入成功（F6-05、E-23）。 */
  async function handleStatePutIfAbsent(raw: unknown): Promise<unknown> {
    const input = parseWith(statePutIfAbsentSchema, raw);
    const created = await deps.store.putIfAbsent(input.key, input.value, input.ttlSeconds);
    return { key: input.key, created };
  }

  /** 按前缀列未过期条目（确认过期扫描，M-07）。 */
  async function handleStateList(raw: unknown): Promise<unknown> {
    const input = parseWith(stateListSchema, raw);
    const items = await deps.store.list(input.prefix);
    return { prefix: input.prefix, count: items.length, items };
  }

  async function handleConfirmTransition(raw: unknown): Promise<unknown> {
    const input = parseWith(confirmTransitionSchema, raw);
    const stateKey = `confirm.${input.key}`;
    const entry = await deps.store.get<Record<string, unknown>>(stateKey);
    if (entry === null) {
      return { key: input.key, transitioned: false, status: 'missing' };
    }
    const result = transitionConfirm({
      key: input.key,
      value: entry.value,
      next: input.next,
      ...(input.expected === undefined ? {} : { expected: input.expected }),
      ...(input.ttlSeconds === undefined ? {} : { ttlSeconds: input.ttlSeconds }),
    });
    if (!result.transitioned || result.value === undefined) {
      return { key: input.key, transitioned: false, status: result.status };
    }
    const swapped = await deps.store.compareAndSwap(
      stateKey,
      entry.value,
      result.value,
      result.ttlSeconds,
    );
    if (!swapped) {
      const current = await deps.store.get<Record<string, unknown>>(stateKey);
      return {
        key: input.key,
        transitioned: false,
        status: String(current?.value?.['status'] ?? 'unknown'),
      };
    }
    return { key: input.key, transitioned: true, status: result.status };
  }

  async function handleWeeklyDoc(raw: unknown): Promise<unknown> {
    const input = parseWith(weeklyDocSchema, raw);
    if (deps.docsClient === undefined) {
      throw new AppError('upstream_failed', '未配置飞书文档客户端（F5-06）');
    }
    const text = renderWeeklyDoc({
      numbers: input.numbers as unknown as WeeklyNumbers,
      ...(input.activity === undefined
        ? {}
        : { activity: input.activity as unknown as WeeklyActivityRow[] }),
      ...(input.missing === undefined ? {} : { missing: input.missing }),
    });
    const blocks: DocBlock[] = text
      .split('\n')
      .map((line, index) =>
        index === 0 ? { type: 'heading1', text: line } : { type: 'text', text: line },
      );
    const created = await deps.docsClient.createDocument(
      `周报 ${todayInShanghai(deps.clock())}`,
      blocks,
    );
    return { url: created.url, docToken: created.token, text };
  }

  async function handleAlert(raw: unknown): Promise<unknown> {
    const input = parseWith(alertSchema, raw);
    if (deps.sendMessage === undefined) {
      throw new AppError('upstream_failed', '未配置发消息依赖（M-09）');
    }
    const stateKey = `alert.${input.code}`;
    if (input.recovered !== true) {
      if ((await deps.store.get(stateKey)) !== null) {
        return { sent: false, duplicate: true };
      }
    } else {
      await deps.store.delete(stateKey);
    }
    const receiveId = deps.config.env.ownerOpenIdS || deps.config.env.ownerOpenIds[0] || '';
    if (receiveId === '') {
      throw new AppError('bad_request', '缺少 OWNER_OPEN_ID_S 或 OWNER_OPEN_IDS');
    }
    const text = `${input.recovered === true ? '已恢复' : '告警'}：${input.title}${input.detail ? `\n${input.detail}` : ''}`;
    if (input.recovered !== true) {
      await deps.store.put(stateKey, { at: deps.clock().toISOString() }, 86400);
    }
    try {
      const sent = await deps.sendMessage({
        app: 'S',
        receiveId,
        receiveIdType: 'open_id',
        text,
      });
      return { sent: true, duplicate: false, messageId: sent.messageId ?? null };
    } catch (error) {
      if (input.recovered !== true) {
        await deps.store.delete(stateKey);
      }
      throw error;
    }
  }

  function rolesIndex() {
    return buildRoleIndex(deps.config.roles);
  }

  function matchesFilter(value: FieldValue | undefined, filter: QueryFilter): boolean {
    if (typeof filter.value === 'string' && filter.value.startsWith('param:')) {
      return true;
    }
    const actual = value ?? null;
    if (filter.op === 'eq') return String(actual) === String(filter.value);
    if (filter.op === 'in') {
      return Array.isArray(filter.value) && filter.value.map(String).includes(String(actual));
    }
    if (filter.op === 'gte') return Number(actual) >= Number(filter.value);
    if (filter.op === 'lte') return Number(actual) <= Number(filter.value);
    return true;
  }

  async function executeRoleQuery(plan: QueryPlanOk): Promise<unknown> {
    const table = plan.tables[0];
    if (table === undefined) {
      return { ok: true, query: plan.query, data: [] };
    }
    if (table === 'tasks') {
      return { ok: true, query: plan.query, delegate: 'tasks', data: null, window: plan.window };
    }
    if (table === 'knowledgeBase') {
      return { ok: true, query: plan.query, delegate: 'docs', data: null };
    }
    if (table === 'restockList') {
      const result = await handleRestock({
        today: todayInShanghai(deps.clock()),
        allowStale: false,
      });
      return {
        ok: true,
        query: plan.query,
        data: (result as { items?: unknown }).items ?? [],
        window: plan.window,
      };
    }
    const key = TABLE_KEYS[table as keyof typeof TABLE_KEYS];
    if (key === undefined) {
      return { ok: true, query: plan.query, data: [], window: plan.window };
    }
    const tableId = tableIdFor(key);
    let rows = await deps.bitableFor(tableId).readAll(tableId);
    const filters = plan.filter.filter(
      (filter) => filter.table === undefined || filter.table === table,
    );
    rows = rows.filter((row) =>
      filters.every((filter) => matchesFilter(row.fields[filter.field], filter)),
    );
    if (plan.orderBy !== undefined) {
      const { field, direction } = plan.orderBy;
      rows.sort((left, right) => {
        const leftValue = left.fields[field];
        const rightValue = right.fields[field];
        if (typeof leftValue === 'number' && typeof rightValue === 'number') {
          return direction === 'asc' ? leftValue - rightValue : rightValue - leftValue;
        }
        const a = String(leftValue ?? '');
        const b = String(rightValue ?? '');
        return direction === 'asc' ? a.localeCompare(b) : b.localeCompare(a);
      });
    }
    const limit = plan.limit ?? 50;
    return {
      ok: true,
      query: plan.query,
      data: rows.slice(0, limit).map((row) => row.fields),
      window: plan.window,
    };
  }

  async function handleDocsCatalog(raw: unknown): Promise<unknown> {
    const input = parseWith(docsCatalogSchema, raw);
    if (deps.docsClient === undefined) {
      throw new AppError('upstream_failed', '未配置飞书文档客户端（F8）');
    }
    const nodes = await deps.docsClient.listWikiNodes(input.spaceId);
    return {
      docs: nodes.map((node) => ({
        token: node.token,
        title: node.title,
        url: node.url,
        summary: '',
        obsolete: isObsoleteTitle(node.title),
      })),
    };
  }

  async function handleDocsRead(raw: unknown): Promise<unknown> {
    const input = parseWith(docsReadSchema, raw);
    if (deps.docsClient === undefined) {
      throw new AppError('upstream_failed', '未配置飞书文档客户端（F8）');
    }
    const documents = [];
    for (const token of input.tokens.slice(0, 3)) {
      documents.push({
        token,
        title: token,
        url: '',
        content: await deps.docsClient.getDocRawContent(token),
      });
    }
    const cut = truncateDocs(documents, input.maxChars);
    return {
      documents: cut.documents,
      citations: buildCitations(cut.documents),
      truncated: cut.truncated,
    };
  }

  function handleRolesConfig(url: URL): unknown {
    const roleId = url.searchParams.get('role');
    if (roleId === null) {
      return { roles: deps.config.roles };
    }
    const role = deps.config.roles.find((candidate) => candidate.id === roleId);
    if (role === undefined) {
      throw new AppError('not_found', `未知角色：${roleId}`);
    }
    return { role };
  }

  function handleRolesAuthorize(raw: unknown): unknown {
    const input = parseWith(roleAuthorizeSchema, raw);
    return authorize(rolesIndex(), input);
  }

  async function handleRolesQuery(raw: unknown): Promise<unknown> {
    const input = parseWith(roleQuerySchema, raw);
    const plan = planQuery(rolesIndex(), input);
    if (!plan.ok) {
      throw new AppError('bad_request', plan.error.message, {
        details: { code: plan.error.code, issues: plan.error.issues },
      });
    }
    return executeRoleQuery(plan);
  }

  async function handleUsageCheck(raw: unknown): Promise<unknown> {
    const input = parseWith(usageCheckSchema, raw);
    const entry = await deps.store.get<UsageState>(USAGE_STATE_KEY);
    const state = rollover(
      entry?.value ?? { day: '', dailyCount: 0, month: '', monthlyCost: 0 },
      deps.clock(),
    );
    const chat = input.kind === 'chat';
    const allowed =
      !chat || (state.dailyCount < limits.dailyLimit && state.monthlyCost < limits.pauseBudget);
    const reason = allowed
      ? 'ok'
      : state.dailyCount >= limits.dailyLimit
        ? 'dailyLimit'
        : 'monthlyBudget';
    return {
      allowed,
      reason,
      dailyCount: state.dailyCount,
      monthCost: state.monthlyCost,
    };
  }

  async function healthBody(): Promise<unknown> {
    const snapshot = await deps.store.get<string>(SNAPSHOT_KEY);
    return {
      ok: true,
      uptime: Math.round(process.uptime()),
      snapshotId: snapshot?.value ?? null,
      version: deps.version ?? '0.1.0',
    };
  }

  async function route(method: string, url: URL, request: IncomingMessage): Promise<unknown> {
    const key = `${method} ${url.pathname}`;
    switch (key) {
      case 'GET /feishu/token':
        return handleFeishuToken(url.searchParams.get('app') ?? '');
      case 'POST /import/parse':
        return handleImport(await jsonBody(request));
      case 'POST /inventory/summarize':
        return handleInventory(await jsonBody(request));
      case 'POST /restock/calc':
        return handleRestock(await jsonBody(request));
      case 'POST /weekly/numbers':
        return handleWeekly(await jsonBody(request));
      case 'POST /usage/check':
        return handleUsageCheck(await jsonBody(request));
      case 'POST /usage/record':
        return handleUsage(await jsonBody(request));
      case 'POST /bitable/read':
        return handleBitableRead(await jsonBody(request));
      case 'POST /bitable/upsert':
        return handleBitableUpsert(await jsonBody(request));
      case 'POST /bitable/append':
        return handleBitableAppend(await jsonBody(request));
      case 'POST /state/get':
        return handleStateGet(await jsonBody(request));
      case 'POST /state/put':
        return handleStatePut(await jsonBody(request));
      case 'POST /state/delete':
        return handleStateDelete(await jsonBody(request));
      case 'POST /state/put-if-absent':
        return handleStatePutIfAbsent(await jsonBody(request));
      case 'POST /state/list':
        return handleStateList(await jsonBody(request));
      case 'POST /confirm/transition':
        return handleConfirmTransition(await jsonBody(request));
      case 'POST /weekly/doc':
        return handleWeeklyDoc(await jsonBody(request));
      case 'POST /alert':
        return handleAlert(await jsonBody(request));
      case 'GET /roles/config':
        return handleRolesConfig(url);
      case 'POST /roles/authorize':
        return handleRolesAuthorize(await jsonBody(request));
      case 'POST /roles/query':
        return handleRolesQuery(await jsonBody(request));
      case 'POST /docs/catalog':
        return handleDocsCatalog(await jsonBody(request));
      case 'POST /docs/read':
        return handleDocsRead(await jsonBody(request));
      default:
        throw new AppError('not_found', `没有这个接口：${key}`);
    }
  }

  function errorBody(error: AppError): {
    error: { code: string; message: string; fields?: unknown };
  } {
    const fields = error.details?.['fields'];
    if (fields === undefined) {
      return { error: { code: error.code, message: error.message } };
    }
    return { error: { code: error.code, message: error.message, fields } };
  }

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const started = Date.now();
    const url = new URL(request.url ?? '/', 'http://localhost');
    const method = request.method ?? 'GET';
    let status = 500;
    let body: unknown;
    try {
      if (method === 'GET' && url.pathname === '/healthz') {
        body = await healthBody();
        status = 200;
      } else if (!isAuthorized(request.headers.authorization)) {
        throw new AppError('unauthorized', '缺少或错误的口令');
      } else {
        body = await route(method, url, request);
        status = 200;
      }
    } catch (error) {
      const appError = toAppError(error);
      status = STATUS[appError.code] ?? 500;
      body = errorBody(appError);
      if (appError.code === 'internal') {
        deps.logger.error({
          event: 'server.error',
          path: url.pathname,
          message: appError.message,
        });
      }
    }
    sendJson(response, status, body);
    deps.logger.info({
      event: 'server.request',
      method,
      path: url.pathname,
      status,
      durationMs: Date.now() - started,
    });
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response);
  });

  async function close(): Promise<void> {
    if (!server.listening) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }

  return { server, close };
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  });
  response.end(text);
}

function strField(row: BitableRecord, name: string): string {
  const value = row.fields[name];
  if (value === undefined || value === null) {
    return '';
  }
  return String(value);
}

function numField(row: BitableRecord, name: string): number | null {
  const value = row.fields[name];
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function nullableText(value: string): string | null {
  return value === '' ? null : value;
}

/** 配置文件里的中文列名（E-06：列名只在 config/file-schemas.json 出现一次）。 */
function columnOf(columns: Record<string, ColumnSpec>, field: string): string {
  for (const [column, spec] of Object.entries(columns)) {
    if (spec.field === field) {
      return column;
    }
  }
  return field;
}

/** 解析结果是英文字段名；写表前换成多维表格的中文列名。 */
function rowsToColumns(
  rows: ParsedRow[],
  columns: Record<string, ColumnSpec>,
): Array<Record<string, FieldValue | undefined>> {
  return rows.map((row) => {
    const mapped: Record<string, FieldValue | undefined> = {};
    for (const [field, value] of Object.entries(row)) {
      mapped[columnOf(columns, field)] = value;
    }
    return mapped;
  });
}

function toSkcSnapshot(row: BitableRecord): SkcSnapshot {
  const incomplete = strField(row, '数据不全');
  return {
    skc: strField(row, 'SKC'),
    skcCode: nullableText(strField(row, 'SKC货号')),
    productName: nullableText(strField(row, '产品名称')),
    shop: nullableText(strField(row, '店铺')),
    platformStock: numField(row, '平台库存') ?? 0,
    sales7d: numField(row, '7天销量合计'),
    sales30d: numField(row, '30天销量合计'),
    dailySales: numField(row, '日均销量'),
    sellableDays: numField(row, '可售天数'),
    outOfStockQty: numField(row, '缺货数量合计'),
    platformSuggestedStock: numField(row, '平台建议备货量合计'),
    rating: numField(row, '评分'),
    reviewCount: numField(row, '评论数'),
    listedDays: numField(row, '上架天数'),
    cart7d: numField(row, '7日加购数'),
    cartTotal: numField(row, '累计加购数'),
    snapshotDate: strField(row, '快照日期'),
    dataComplete: incomplete !== '是' && incomplete !== 'true',
    missingFields: [],
  };
}

function toMasterEntry(row: BitableRecord): ProductMasterEntry {
  const stop = strField(row, '停止补货标记');
  return {
    skc: strField(row, 'SKC'),
    safeStock: numField(row, '单独安全库存'),
    restockCycleDays: numField(row, '单独补货周期'),
    stopRestock: ['是', 'true', '1', '勾选'].includes(stop),
  };
}

function latestSnapshotDate(rows: BitableRecord[]): string | null {
  let latest: string | null = null;
  for (const row of rows) {
    const value = strField(row, '快照日期');
    if (value !== '' && (latest === null || value > latest)) {
      latest = value;
    }
  }
  return latest;
}

function sumOf(rows: BitableRecord[], field: string): number | null {
  if (rows.length === 0) {
    return null;
  }
  let total = 0;
  for (const row of rows) {
    total += numField(row, field) ?? 0;
  }
  return total;
}

function activityResult(value: string): WeeklyActivityRow['result'] | null {
  if (value === '成功' || value === '失败' || value === '待确认') {
    return value;
  }
  return null;
}

function bandOf(value: string): SalesBand {
  switch (value) {
    case '热销':
    case 'hot':
      return 'hot';
    case '稳定':
    case 'stable':
      return 'stable';
    case '观察':
    case 'observe':
      return 'observe';
    default:
      return 'slow';
  }
}
