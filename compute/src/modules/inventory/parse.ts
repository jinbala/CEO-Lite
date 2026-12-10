/** 全量库存流式解析、结构校验与 SKC 汇总（F2-13 ~ F2-17、EP-F2-05/06）。 */
import path from 'node:path';
import { ISSUE } from '../../core/issue-codes.js';
import {
  isMissing,
  parseInteger,
  parseNumber,
  parseSkuId,
  parseText,
  round2,
} from '../../core/numbers.js';
import { isValidDateString, todayInShanghai } from '../../core/time.js';
import type { FieldValue, ValidationIssue } from '../../core/types.js';
import { type InventorySchema, loadInventorySchema } from './schema.js';
import type {
  FocusSkuRow,
  InventoryParseResult,
  InventoryParseStats,
  InventorySkuRow,
  SkcAggregate,
} from './types.js';
import { forEachSheetRow, type SheetRow } from './xlsx-stream.js';
import { comparePartNames, openZipParts, type ZipPart } from './zip.js';

export { comparePartNames };

export interface InventoryParseOptions {
  today: string;
  salesWindowDays: number;
}

/** 第三类需关注原因；补货模块算完后用它回填（F2-14、F2-17）。 */
export const RESTOCK_FOCUS_REASON = '所属 SKC 触发补货';

const MAX_ISSUES = 100;
const FALLBACK_SALES_WINDOW_DAYS = 7;
const PREFIXED_DATE_PATTERN = /库存全量_(\d{4})(\d{2})(\d{2})_\d{6}/;
const LOOSE_DATE_PATTERN = /(\d{4})(\d{2})(\d{2})_\d{6}/;

interface ColumnMap {
  byField: Map<string, number>;
  missing: string[];
}

interface MutableSkc {
  skc: string;
  skcCode: string | null;
  productName: string | null;
  shop: string | null;
  platformStock: number;
  sales7d: number;
  sales30d: number;
  outOfStockQty: number;
  platformSuggestedStock: number;
  rating: number | null;
  reviewCount: number | null;
  listedDays: number | null;
  cart7d: number | null;
  cartTotal: number | null;
  presentFields: Set<string>;
  skuCount: number;
}

interface PendingFocusRow {
  skuId: string;
  skc: string;
  reason: string;
  available: number | null;
  sales7d: number | null;
}

interface ParseState {
  schema: InventorySchema;
  skuIds: Set<string>;
  skcShops: Map<string, string | null>;
  skcs: Map<string, MutableSkc>;
  focusRows: PendingFocusRow[];
  issues: ValidationIssue[];
  partNames: string[];
  parts: number;
  rowsProcessed: number;
  retainedRows: number;
  retainedRowsMax: number;
  aborted: boolean;
  structural: boolean;
}

interface NormalizedOptions {
  today: string;
  salesWindowDays: number;
}

let lastStats: InventoryParseStats | undefined;

export function getLastInventoryParseStats(): InventoryParseStats | undefined {
  return lastStats;
}

export async function parseInventoryZip(
  zipPath: string,
  options: InventoryParseOptions,
): Promise<InventoryParseResult> {
  return runInventoryParse(openZipParts(zipPath), options, path.basename(zipPath));
}

export async function parseInventoryBuffers(
  parts: Array<{ name: string; buffer: Buffer }>,
  options: InventoryParseOptions,
): Promise<InventoryParseResult> {
  const sorted = sortParts(parts);
  const sourceName = sorted[0]?.name ?? '';
  return runInventoryParse(iterateParts(sorted), options, sourceName);
}

/** 分片按文件名排序，part-2 必须排在 part-10 前面。 */
export function sortParts(
  parts: Array<{ name: string; buffer: Buffer }>,
): Array<{ name: string; buffer: Buffer }> {
  return [...parts].sort((left, right) => comparePartNames(left.name, right.name));
}

/** 补货模块回填第三类原因：只给已有 focus 行追加，不凭空造行（T-03 由补货模块负责）。 */
export function addRestockFocusReason(
  rows: FocusSkuRow[],
  restockSkcs: Iterable<string>,
): FocusSkuRow[] {
  const targets = new Set(restockSkcs);
  return rows.map((row) => {
    if (!targets.has(row.skc) || row.reason.includes(RESTOCK_FOCUS_REASON)) {
      return row;
    }
    return { ...row, reason: `${row.reason}；${RESTOCK_FOCUS_REASON}` };
  });
}

async function* iterateParts(
  parts: Array<{ name: string; buffer: Buffer }>,
): AsyncGenerator<ZipPart> {
  for (const part of parts) {
    yield part;
  }
}

async function runInventoryParse(
  parts: AsyncIterable<ZipPart>,
  options: InventoryParseOptions,
  sourceName: string,
): Promise<InventoryParseResult> {
  const startedAt = Date.now();
  const normalized = normalizeOptions(options);
  const state = createState(loadInventorySchema());
  try {
    for await (const part of parts) {
      if (state.aborted) {
        break;
      }
      state.parts += 1;
      state.partNames.push(part.name);
      try {
        await parsePartBuffer(part, state);
      } catch (error) {
        pushIssue(
          state,
          {
            code: ISSUE.badFile,
            message: `分片 ${part.name} 解析失败：${messageOf(error)}`,
          },
          true,
        );
      }
    }
  } catch (error) {
    pushIssue(state, { code: ISSUE.badFile, message: `读取文件失败：${messageOf(error)}` }, true);
  }

  if (state.parts === 0 && !state.structural) {
    pushIssue(state, { code: ISSUE.emptyFile, message: 'ZIP 内没有可解析的 .xlsx 分片' }, true);
  }
  const resolution =
    state.parts === 0
      ? { date: '', structural: state.structural }
      : resolveSnapshotDate(state, normalized.today, sourceName);
  if (!state.structural && state.skuIds.size === 0) {
    pushIssue(state, { code: ISSUE.emptyFile, message: '库存文件里没有可用的 SKU 行' }, true);
  }

  const stats: InventoryParseStats = {
    parts: state.parts,
    rowsProcessed: state.rowsProcessed,
    retainedRowsMax: state.retainedRowsMax,
    skuCount: state.skuIds.size,
    skcCount: state.skcs.size,
    durationMs: Date.now() - startedAt,
  };

  if (state.structural) {
    lastStats = { ...stats, skuCount: 0, skcCount: 0 };
    return {
      snapshotDate: resolution.date,
      skuCount: 0,
      skcCount: 0,
      aggregates: [],
      focusRows: [],
      report: { ok: false, issues: state.issues },
    };
  }

  const aggregates = [...state.skcs.values()].map((item) =>
    toAggregate(item, state.schema, normalized.salesWindowDays),
  );
  const focusRows: FocusSkuRow[] = state.focusRows.map((row) => ({
    ...row,
    snapshotDate: resolution.date,
  }));
  lastStats = stats;
  return {
    snapshotDate: resolution.date,
    skuCount: stats.skuCount,
    skcCount: aggregates.length,
    aggregates,
    focusRows,
    report: { ok: true, issues: state.issues },
  };
}

async function parsePartBuffer(part: ZipPart, state: ParseState): Promise<void> {
  let sheetIndex = -1;
  let columns: ColumnMap | null = null;
  await forEachSheetRow(part.buffer, (row) => {
    if (state.aborted) {
      return;
    }
    if (row.sheetIndex !== sheetIndex) {
      sheetIndex = row.sheetIndex;
      columns = mapHeader(row.values, state.schema);
      if (columns.missing.length > 0) {
        for (const field of columns.missing) {
          pushIssue(
            state,
            {
              code: ISSUE.missingColumn,
              message: `分片 ${part.name} 缺少列：${field}`,
              field,
              value: field,
            },
            true,
          );
        }
        columns = null;
      }
      return;
    }
    if (columns === null) {
      return;
    }
    handleDataRow(row, columns, state, part.name);
  });
}

function mapHeader(values: unknown[], schema: InventorySchema): ColumnMap {
  const byField = new Map<string, number>();
  for (let index = 1; index < values.length; index += 1) {
    const header = parseText(values[index]);
    if (header === null) {
      continue;
    }
    const field = schema.headerToField.get(header);
    if (field !== undefined && !byField.has(field)) {
      byField.set(field, index);
    }
  }
  return {
    byField,
    missing: schema.requiredColumnFields.filter((field) => !byField.has(field)),
  };
}

function handleDataRow(
  row: SheetRow,
  columns: ColumnMap,
  state: ParseState,
  partName: string,
): void {
  state.retainedRows += 1;
  state.retainedRowsMax = Math.max(state.retainedRowsMax, state.retainedRows);
  try {
    handleDataRowInner(row, columns, state, partName);
  } finally {
    state.retainedRows -= 1;
  }
}

function handleDataRowInner(
  row: SheetRow,
  columns: ColumnMap,
  state: ParseState,
  partName: string,
): void {
  const values = row.values;
  if (!values.some((value) => !isMissing(value))) {
    return;
  }
  state.rowsProcessed += 1;
  for (const field of state.schema.quantityFields) {
    const value = parseNumber(readField(values, columns, field));
    if (value !== null && value < 0) {
      pushIssue(
        state,
        {
          code: ISSUE.negativeNumber,
          message: `分片 ${partName} 第 ${row.rowNumber} 行的 ${field} 为负数：${value}`,
          row: row.rowNumber,
          field,
          value,
        },
        true,
      );
      return;
    }
  }
  const skuRow = toInventoryRow(values, columns);
  if (skuRow === null) {
    pushIssue(
      state,
      {
        code: ISSUE.missingRequiredValue,
        message: `分片 ${partName} 第 ${row.rowNumber} 行缺少 SKU ID 或 SKC，已跳过`,
        row: row.rowNumber,
      },
      false,
    );
    return;
  }
  if (state.skuIds.has(skuRow.skuId)) {
    pushIssue(
      state,
      {
        code: ISSUE.duplicateSku,
        message: `SKU ID 重复：${skuRow.skuId}（分片 ${partName} 第 ${row.rowNumber} 行）`,
        row: row.rowNumber,
        field: 'skuId',
        value: skuRow.skuId,
      },
      true,
    );
    return;
  }
  state.skuIds.add(skuRow.skuId);
  const knownShop = registerShop(state, skuRow.skc, skuRow.shop);
  if (knownShop !== null) {
    pushIssue(
      state,
      {
        code: ISSUE.skcCrossShop,
        message: `同一 SKC 跨店铺：${skuRow.skc}（${knownShop} / ${skuRow.shop ?? ''}）`,
        field: 'shop',
        value: skuRow.skc,
      },
      true,
    );
    return;
  }
  updateAggregate(state, skuRow);
  collectFocusRow(state, skuRow);
}

function registerShop(state: ParseState, skc: string, shop: string | null): string | null {
  const known = state.skcShops.get(skc);
  if (known === undefined) {
    state.skcShops.set(skc, shop);
    return null;
  }
  if (shop === null) {
    return null;
  }
  if (known === null) {
    state.skcShops.set(skc, shop);
    return null;
  }
  return known === shop ? null : known;
}

function updateAggregate(state: ParseState, row: InventorySkuRow): void {
  let item = state.skcs.get(row.skc);
  if (item === undefined) {
    item = {
      skc: row.skc,
      skcCode: null,
      productName: null,
      shop: null,
      platformStock: 0,
      sales7d: 0,
      sales30d: 0,
      outOfStockQty: 0,
      platformSuggestedStock: 0,
      rating: null,
      reviewCount: null,
      listedDays: null,
      cart7d: null,
      cartTotal: null,
      presentFields: new Set<string>(),
      skuCount: 0,
    };
    state.skcs.set(row.skc, item);
  }
  item.skuCount += 1;
  item.platformStock += (row.available ?? 0) + (row.shipped ?? 0) + (row.toBeShipped ?? 0);
  item.sales7d += row.sales7d ?? 0;
  item.sales30d += row.sales30d ?? 0;
  item.outOfStockQty += row.outOfStockQty ?? 0;
  item.platformSuggestedStock += row.platformSuggestedStock ?? 0;
  item.skcCode ??= row.skcCode;
  item.productName ??= row.productName;
  item.shop ??= row.shop;
  item.rating ??= row.rating;
  item.reviewCount ??= row.reviewCount;
  item.listedDays ??= row.listedDays;
  item.cart7d ??= row.cart7d;
  item.cartTotal ??= row.cartTotal;
  for (const field of state.schema.completenessFields) {
    if (!item.presentFields.has(field) && fieldValue(row, field) !== null) {
      item.presentFields.add(field);
    }
  }
}

function collectFocusRow(state: ParseState, row: InventorySkuRow): void {
  const outOfStock = row.outOfStockQty ?? 0;
  const sales30d = row.sales30d ?? 0;
  const stock = (row.available ?? 0) + (row.shipped ?? 0) + (row.toBeShipped ?? 0);
  const reasons: string[] = [];
  if (outOfStock > 0) {
    reasons.push(`缺货数量 ${outOfStock} > 0`);
  }
  if (stock === 0 && sales30d > 0) {
    reasons.push(`平台库存为 0，30 天销量 ${sales30d} > 0`);
  }
  if (reasons.length === 0) {
    return;
  }
  state.focusRows.push({
    skuId: row.skuId,
    skc: row.skc,
    reason: reasons.join('；'),
    available: row.available,
    sales7d: row.sales7d,
  });
}

function toAggregate(
  item: MutableSkc,
  schema: InventorySchema,
  salesWindowDays: number,
): SkcAggregate {
  const rawDailySales = item.sales7d / salesWindowDays;
  const missingFields = schema.completenessFields.filter((field) => !item.presentFields.has(field));
  return {
    skc: item.skc,
    skcCode: item.skcCode,
    productName: item.productName,
    shop: item.shop,
    platformStock: item.platformStock,
    sales7d: item.sales7d,
    sales30d: item.sales30d,
    dailySales: round2(rawDailySales),
    sellableDays: rawDailySales === 0 ? null : round2(item.platformStock / rawDailySales),
    outOfStockQty: item.outOfStockQty,
    platformSuggestedStock: item.platformSuggestedStock,
    rating: item.rating,
    reviewCount: item.reviewCount,
    listedDays: item.listedDays,
    cart7d: item.cart7d ?? 0,
    cartTotal: item.cartTotal ?? 0,
    dataComplete: missingFields.length === 0,
    missingFields,
    skuCount: item.skuCount,
  };
}

function toInventoryRow(values: unknown[], columns: ColumnMap): InventorySkuRow | null {
  const skuId = parseSkuId(readField(values, columns, 'skuId'));
  const skc = parseText(readField(values, columns, 'skc'));
  if (skuId === null || skc === null) {
    return null;
  }
  return {
    skuId,
    skc,
    productName: parseText(readField(values, columns, 'productName')),
    skcCode: parseText(readField(values, columns, 'skcCode')),
    shop: parseText(readField(values, columns, 'shop')),
    sales1d: parseInteger(readField(values, columns, 'sales1d')),
    sales7d: parseInteger(readField(values, columns, 'sales7d')),
    sales30d: parseInteger(readField(values, columns, 'sales30d')),
    available: parseInteger(readField(values, columns, 'available')),
    shipped: parseInteger(readField(values, columns, 'shipped')),
    toBeShipped: parseInteger(readField(values, columns, 'toBeShipped')),
    toBeReviewed: parseInteger(readField(values, columns, 'toBeReviewed')),
    outOfStockQty: parseInteger(readField(values, columns, 'outOfStockQty')),
    platformSuggestedStock: parseInteger(readField(values, columns, 'platformSuggestedStock')),
    listedDays: parseInteger(readField(values, columns, 'listedDays')),
    rating: parseNumber(readField(values, columns, 'rating')),
    reviewCount: parseInteger(readField(values, columns, 'reviewCount')),
    cart7d: parseInteger(readField(values, columns, 'cart7d')),
    cartTotal: parseInteger(readField(values, columns, 'cartTotal')),
  };
}

function fieldValue(row: InventorySkuRow, field: string): FieldValue {
  return row[field] ?? null;
}

function readField(values: unknown[], columns: ColumnMap, field: string): unknown {
  const index = columns.byField.get(field);
  if (index === undefined) {
    return null;
  }
  return values[index] ?? null;
}

function resolveSnapshotDate(
  state: ParseState,
  today: string,
  sourceName: string,
): { date: string; structural: boolean } {
  const candidates = new Set<string>();
  for (const name of [...state.partNames, sourceName]) {
    const candidate = dateFromName(name);
    if (candidate !== null) {
      candidates.add(candidate);
    }
  }
  const dates = [...candidates].sort();
  const date = dates[0];
  if (date === undefined) {
    pushIssue(
      state,
      {
        code: ISSUE.badDate,
        message: '文件名里没有库存快照日期（应为 库存全量_YYYYMMDD_HHMMSS）',
      },
      true,
    );
    return { date: '', structural: true };
  }
  if (dates.length > 1) {
    pushIssue(
      state,
      { code: ISSUE.badDate, message: `同一批分片的快照日期不一致：${dates.join('、')}` },
      true,
    );
    return { date, structural: true };
  }
  if (!isValidDateString(date)) {
    pushIssue(
      state,
      { code: ISSUE.badDate, message: `快照日期不是合法日期：${date}`, value: date },
      true,
    );
    return { date, structural: true };
  }
  if (date > today) {
    pushIssue(
      state,
      { code: ISSUE.futureDate, message: `快照日期晚于今天：${date} > ${today}`, value: date },
      true,
    );
    return { date, structural: true };
  }
  return { date, structural: false };
}

function dateFromName(name: string): string | null {
  const normalized = name.replace(/\\/g, '/');
  const file = normalized.slice(normalized.lastIndexOf('/') + 1);
  const match = PREFIXED_DATE_PATTERN.exec(file) ?? LOOSE_DATE_PATTERN.exec(file);
  if (match === null) {
    return null;
  }
  const [, year, month, day] = match;
  if (year === undefined || month === undefined || day === undefined) {
    return null;
  }
  return `${year}-${month}-${day}`;
}

function createState(schema: InventorySchema): ParseState {
  return {
    schema,
    skuIds: new Set<string>(),
    skcShops: new Map<string, string | null>(),
    skcs: new Map<string, MutableSkc>(),
    focusRows: [],
    issues: [],
    partNames: [],
    parts: 0,
    rowsProcessed: 0,
    retainedRows: 0,
    retainedRowsMax: 0,
    aborted: false,
    structural: false,
  };
}

function pushIssue(state: ParseState, issue: ValidationIssue, structural: boolean): void {
  if (state.issues.length < MAX_ISSUES) {
    state.issues.push(issue);
  }
  if (structural) {
    state.structural = true;
    state.aborted = true;
  }
}

function normalizeOptions(options: InventoryParseOptions): NormalizedOptions {
  const today = isValidDateString(options.today) ? options.today : todayInShanghai();
  const salesWindowDays =
    Number.isFinite(options.salesWindowDays) && options.salesWindowDays > 0
      ? options.salesWindowDays
      : FALLBACK_SALES_WINDOW_DAYS;
  return { today, salesWindowDays };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
