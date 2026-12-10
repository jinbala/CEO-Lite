/** 数值/文本解析：店小秘导出的数字是字符串，“--”表示缺失（F2-05、F2-10）。 */

const MISSING_MARKERS = new Set(['', '--', '-', 'null', 'undefined', 'n/a', 'na']);

export function isMissing(raw: unknown): boolean {
  if (raw === null || raw === undefined) {
    return true;
  }
  if (typeof raw === 'string') {
    return MISSING_MARKERS.has(raw.trim().toLowerCase());
  }
  return false;
}

export function parseText(raw: unknown): string | null {
  if (isMissing(raw)) {
    return null;
  }
  if (typeof raw === 'string') {
    return raw.trim();
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw);
  }
  // 富文本、公式等对象：取纯文本字段。
  if (typeof raw === 'object') {
    const candidate = raw as { text?: unknown; result?: unknown };
    if (typeof candidate.text === 'string') {
      return candidate.text.trim();
    }
    if (typeof candidate.result === 'string' || typeof candidate.result === 'number') {
      return String(candidate.result);
    }
  }
  return null;
}

/** SKU ID 必须原样保留：前导零、超长数字都不能经过浮点数（F2-10）。 */
export function parseSkuId(raw: unknown): string | null {
  const text = parseText(raw);
  if (text === null) {
    return null;
  }
  return text;
}

export function parseNumber(raw: unknown): number | null {
  if (isMissing(raw)) {
    return null;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw.trim().replace(/,/g, '').replace(/％|%/g, '');
  if (cleaned === '') {
    return null;
  }
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

export function parseInteger(raw: unknown): number | null {
  const value = parseNumber(raw);
  if (value === null) {
    return null;
  }
  return Math.trunc(value);
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function ceilNonNegative(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.ceil(value);
}

export function divideOrNull(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return null;
  }
  return numerator / denominator;
}
