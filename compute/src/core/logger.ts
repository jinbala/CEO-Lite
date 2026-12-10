import { createHash } from 'node:crypto';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** 这些键的值一律不落日志（E-24、G-05）。 */
const SECRET_KEY_PATTERN = /(secret|token|password|passwd|authorization|appsecret|apikey)/i;

export interface LogFields {
  event: string;
  requestId?: string;
  [key: string]: unknown;
}

export interface Logger {
  debug(fields: LogFields): void;
  info(fields: LogFields): void;
  warn(fields: LogFields): void;
  error(fields: LogFields): void;
  child(extra: Record<string, unknown>): Logger;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** 用户消息只记长度与摘要，不记原文（E-24）。 */
export function summarizeText(value: string): { length: number; digest: string } {
  return { length: value.length, digest: sha256Hex(value).slice(0, 12) };
}

export function redactValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item));
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SECRET_KEY_PATTERN.test(key) ? '[redacted]' : redactValue(item);
    }
    return output;
  }
  return value;
}

export interface LoggerOptions {
  module: string;
  level?: LogLevel;
  sink?: (line: string) => void;
  clock?: () => Date;
  base?: Record<string, unknown>;
}

export function createLogger(options: LoggerOptions): Logger {
  const level = options.level ?? 'info';
  const sink = options.sink ?? ((line: string) => process.stdout.write(`${line}\n`));
  const clock = options.clock ?? (() => new Date());
  const base = options.base ?? {};

  const emit = (entryLevel: LogLevel, fields: LogFields): void => {
    if (LEVEL_WEIGHT[entryLevel] < LEVEL_WEIGHT[level]) {
      return;
    }
    const record: Record<string, unknown> = {
      ts: clock().toISOString(),
      level: entryLevel,
      module: options.module,
      ...(redactValue(base) as Record<string, unknown>),
      ...(redactValue(fields) as Record<string, unknown>),
    };
    sink(JSON.stringify(record));
  };

  return {
    debug: (fields) => emit('debug', fields),
    info: (fields) => emit('info', fields),
    warn: (fields) => emit('warn', fields),
    error: (fields) => emit('error', fields),
    child: (extra) =>
      createLogger({
        module: options.module,
        level,
        sink,
        clock,
        base: { ...base, ...extra },
      }),
  };
}
