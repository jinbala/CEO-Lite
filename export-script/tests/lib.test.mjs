import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  beijingMinutes,
  dateRange,
  findExportFiles,
  nextRunAt,
  postWithRetry,
  readConfig,
  runUpload,
} from '../lib.mjs';

test('config requires secrets, defaults export folder and exposes browser schedule config', () => {
  assert.throws(() => readConfig({}), /EXPORT_WEBHOOK_URL/);
  const cfg = readConfig({
    EXPORT_WEBHOOK_URL: 'https://example.invalid/hook',
    EXPORT_SHARED_TOKEN: 'secret',
  });
  assert.equal(cfg.exportDir, 'D:\\店小秘导出');
  assert.equal(cfg.token, 'secret');
  assert.equal(cfg.scheduleHour, 6);
  assert.equal(cfg.scheduleMinute, 0);
  assert.equal(cfg.browser.downloadDir, 'D:\\店小秘导出');
  assert.equal(cfg.timeouts.downloadMs, 120_000);
  assert.equal(cfg.inventory.maxShards, 100);
  assert.equal(cfg.stateFile, path.resolve('D:\\店小秘导出\\.export-state.json'));
});

test('Beijing schedule helpers use Asia/Shanghai', () => {
  const before = new Date('2026-12-11T05:30:00+08:00');
  assert.equal(beijingMinutes(before), 330);
  assert.equal(nextRunAt(before).toISOString(), '2026-12-10T22:00:00.000Z');
  const atSix = new Date('2026-12-11T06:00:00+08:00');
  assert.equal(nextRunAt(atSix).toISOString(), '2026-12-11T22:00:00.000Z');
});

test('date range is previous seven days through yesterday in Beijing time', () => {
  assert.deepEqual(dateRange(new Date('2026-01-01T00:30:00.000Z')), {
    startDate: '2025-12-24',
    endDate: '2025-12-31',
  });
});

test('uploads recognized files as multipart with token and content hash; retries transient failures', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'export-script-'));
  try {
    await mkdir(path.join(dir, 'nested'));
    await writeFile(path.join(dir, '店铺日汇总_2026.xlsx'), 'sample');
    await writeFile(path.join(dir, 'ignored.txt'), 'ignored');
    const files = await findExportFiles(dir);
    assert.equal(files.length, 1);
    let calls = 0;
    const logs = [];
    const count = await runUpload(
      {
        exportDir: dir,
        uploadUrl: 'https://hook.invalid',
        token: 't',
        attempts: 2,
        baseDelayMs: 0,
      },
      {
        fetchImpl: async (_url, options) => {
          calls += 1;
          assert.equal(options.headers['x-bridge-token'], 't');
          assert.match(options.headers['idempotency-key'], /^[a-f0-9]{64}$/);
          assert.ok(options.body instanceof FormData);
          if (calls === 1) return new Response('', { status: 503 });
          return new Response('', { status: 200 });
        },
        logger: { info: (line) => logs.push(line), error: (line) => logs.push(line) },
      },
    );
    assert.equal(count, 1);
    assert.equal(calls, 2);
    assert.equal(logs.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('retry exhaustion rejects instead of reporting success', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'export-script-'));
  const file = path.join(dir, '平台利润_test.xlsx');
  try {
    await writeFile(file, 'x');
    await assert.rejects(
      postWithRetry('https://hook.invalid', 't', file, {
        attempts: 2,
        baseDelayMs: 0,
        fetchImpl: async () => new Response('', { status: 500 }),
        logger: { info() {}, error() {} },
      }),
      /HTTP 500/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
