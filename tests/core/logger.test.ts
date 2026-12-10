import { describe, expect, it } from 'vitest';
import { createLogger, redactValue, summarizeText } from '../../compute/src/core/logger.js';

describe('logger', () => {
  it('writes one JSON line per event with module and level', () => {
    const lines: string[] = [];
    const logger = createLogger({
      module: 'test',
      sink: (line) => lines.push(line),
      clock: () => new Date('2026-12-10T00:00:00.000Z'),
    });
    logger.info({ event: 'started', requestId: 'r1' });
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(record['module']).toBe('test');
    expect(record['level']).toBe('info');
    expect(record['event']).toBe('started');
    expect(record['ts']).toBe('2026-12-10T00:00:00.000Z');
  });

  it('drops below-level events', () => {
    const lines: string[] = [];
    const logger = createLogger({
      module: 'test',
      level: 'warn',
      sink: (line) => lines.push(line),
    });
    logger.debug({ event: 'debug' });
    logger.info({ event: 'info' });
    logger.warn({ event: 'warn' });
    expect(lines).toHaveLength(1);
  });

  it('redacts secrets recursively and summarizes text', () => {
    expect(redactValue({ appSecret: 'x', nested: { token: 'y', ok: 1 } })).toEqual({
      appSecret: '[redacted]',
      nested: { token: '[redacted]', ok: 1 },
    });
    const summary = summarizeText('hello world');
    expect(summary.length).toBe(11);
    expect(summary.digest).toHaveLength(12);
  });

  it('merges child fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ module: 'test', sink: (line) => lines.push(line) }).child({
      requestId: 'abc',
    });
    logger.info({ event: 'child' });
    expect(JSON.parse(lines[0] ?? '{}')['requestId']).toBe('abc');
  });
});
