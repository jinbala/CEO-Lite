/** 桥接进程内部用的小工具：不做业务判断，只做安全取值。 */

export type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as JsonRecord;
}

/** 按路径取非空字符串；任一层缺失或为空串时返回 undefined。 */
export function pickString(source: JsonRecord | null, ...path: string[]): string | undefined {
  let current: unknown = source;
  for (const key of path) {
    const record = asRecord(current);
    if (record === null) {
      return undefined;
    }
    current = record[key];
  }
  if (typeof current !== 'string') {
    return undefined;
  }
  const trimmed = current.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
