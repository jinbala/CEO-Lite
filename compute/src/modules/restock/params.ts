/** T-11 参数行 → 参数对象（F3-19、INV-17）：未知参数名忽略，值非法时保留缺省值。 */
import { parseNumber, parseText } from '../../core/numbers.js';
import type { RestockParams } from '../../core/types.js';

type NumericKey =
  | 'salesWindowDays'
  | 'restockCycleDays'
  | 'safetyDays'
  | 'hotSalesThreshold'
  | 'stableLowerBound'
  | 'observeLowerBound'
  | 'hotStockDays'
  | 'stableStockDays'
  | 'qualityRiskReviewCount'
  | 'qualityRiskRating'
  | 'overstockSellDays'
  | 'newProductExemptDays'
  | 'growthCart7d'
  | 'growthCartRatio'
  | 'staleStockDays'
  | 'maxMessageItems';

interface NumericSpec {
  /** 参数名（与 config/params.default.json 的 labels 一致，T-11 里用户看到的就是这个）。 */
  label: string;
  integer: boolean;
  min: number;
  /** 允许写成百分比（“30%” → 0.3）。 */
  percent?: boolean;
}

const NUMERIC_SPECS: Record<NumericKey, NumericSpec> = {
  salesWindowDays: { label: '日均销量天数', integer: true, min: 1 },
  restockCycleDays: { label: '补货周期', integer: true, min: 1 },
  safetyDays: { label: '安全天数', integer: true, min: 0 },
  hotSalesThreshold: { label: '热销阈值', integer: true, min: 0 },
  stableLowerBound: { label: '稳定下限', integer: true, min: 0 },
  observeLowerBound: { label: '观察下限', integer: true, min: 0 },
  hotStockDays: { label: '热销备货天数', integer: true, min: 0 },
  stableStockDays: { label: '稳定备货天数', integer: true, min: 0 },
  qualityRiskReviewCount: { label: '质量风险评论数', integer: true, min: 0 },
  qualityRiskRating: { label: '质量风险评分', integer: false, min: 0 },
  overstockSellDays: { label: '积压可售天数', integer: false, min: 0 },
  newProductExemptDays: { label: '新品豁免上架天数', integer: true, min: 0 },
  growthCart7d: { label: '可能起量7日加购', integer: true, min: 0 },
  growthCartRatio: { label: '可能起量占累计加购比例', integer: false, min: 0, percent: true },
  staleStockDays: { label: '库存过期天数', integer: true, min: 1 },
  maxMessageItems: { label: '消息最多列出条数', integer: true, min: 1 },
};

const DEADLINE_LABEL = '补货任务截止时刻';
const REVIEW_COUNT_INCLUSIVE_KEY = 'qualityRiskReviewCountInclusive';
const DEADLINE_PATTERN = /^(\d{1,2}):(\d{2})$/;

/** 参数名比较时忽略空白与大小写，避免表里多打个空格就失效。 */
function normalizeName(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase();
}

function parseNumeric(spec: NumericSpec, raw: string): number | null {
  const value = parseNumber(raw);
  if (value === null) {
    return null;
  }
  const percent = spec.percent === true && /[%％]/.test(raw);
  const scaled = percent ? value / 100 : value;
  if (!Number.isFinite(scaled) || scaled < spec.min) {
    return null;
  }
  if (spec.integer && !Number.isInteger(scaled)) {
    return null;
  }
  return scaled;
}

function parseClock(raw: string): string | null {
  const text = parseText(raw);
  if (text === null) {
    return null;
  }
  const match = DEADLINE_PATTERN.exec(text);
  if (match === null) {
    return null;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    return null;
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function parseFlag(raw: string): boolean | null {
  const text = normalizeName(parseText(raw) ?? '');
  if (text === '') {
    return null;
  }
  if (['true', '1', '是', 'y', 'yes', 'on'].includes(text)) {
    return true;
  }
  if (['false', '0', '否', 'n', 'no', 'off'].includes(text)) {
    return false;
  }
  return null;
}

function lookupNames(): Map<string, NumericKey> {
  const lookup = new Map<string, NumericKey>();
  const entries = Object.entries(NUMERIC_SPECS) as Array<[NumericKey, NumericSpec]>;
  for (const [key, spec] of entries) {
    lookup.set(normalizeName(key), key);
    lookup.set(normalizeName(spec.label), key);
  }
  return lookup;
}

const NAME_LOOKUP = lookupNames();

export function paramsFromRows(
  rows: Array<{ name: string; value: string }>,
  defaults: RestockParams,
): RestockParams {
  const result: RestockParams = { ...defaults };
  for (const row of rows) {
    const name = normalizeName(row.name);
    const numericKey = NAME_LOOKUP.get(name);
    if (numericKey !== undefined) {
      const spec = NUMERIC_SPECS[numericKey];
      const parsed = parseNumeric(spec, row.value);
      if (parsed !== null) {
        result[numericKey] = parsed;
      }
      continue;
    }
    if (name === normalizeName(DEADLINE_LABEL)) {
      const clock = parseClock(row.value);
      if (clock !== null) {
        result.restockTaskDeadline = clock;
      }
      continue;
    }
    if (name === normalizeName(REVIEW_COUNT_INCLUSIVE_KEY)) {
      const flag = parseFlag(row.value);
      if (flag !== null) {
        result.qualityRiskReviewCountInclusive = flag;
      }
    }
  }
  return result;
}
