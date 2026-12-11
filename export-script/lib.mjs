import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { readBrowserOptions } from './browser.mjs';

export const DEFAULT_DOWNLOAD_DIR = 'D:\\店小秘导出';
export const FILE_PREFIXES = ['店铺日汇总_', '平台利润_', '销量统计_', '库存全量_'];

function integerFromEnv(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name]?.trim();
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function numberFromEnv(env, name, fallback, { min = 0 } = {}) {
  const raw = env[name]?.trim();
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(value) || value < min) {
    throw new Error(`${name} must be a number >= ${min}`);
  }
  return value;
}

export function beijingParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
  };
}

export function beijingDay(now = new Date()) {
  const parts = beijingParts(now);
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function beijingMinutes(now = new Date()) {
  const parts = beijingParts(now);
  return parts.hour * 60 + parts.minute;
}

/** 下一次北京时间 hour:minute；正好在目标时刻时返回下一天。 */
export function nextRunAt(now = new Date(), hour = 6, minute = 0) {
  const parts = beijingParts(now);
  let target = Date.UTC(parts.year, parts.month - 1, parts.day, hour - 8, minute, 0, 0);
  if (target <= now.getTime()) target += 24 * 60 * 60 * 1000;
  return new Date(target);
}

export function readConfig(env = process.env) {
  const required = (name) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Missing required configuration: ${name}`);
    return value;
  };
  const attempts = integerFromEnv(env, 'EXPORT_UPLOAD_ATTEMPTS', 5, { min: 1 });
  const baseDelayMs = numberFromEnv(env, 'EXPORT_RETRY_BASE_MS', 1000);
  const scheduleHour = integerFromEnv(env, 'EXPORT_SCHEDULE_HOUR', 6, { min: 0, max: 23 });
  const scheduleMinute = integerFromEnv(env, 'EXPORT_SCHEDULE_MINUTE', 0, { min: 0, max: 59 });
  const backoffBaseMs = numberFromEnv(env, 'EXPORT_BACKOFF_BASE_MS', 60_000, { min: 1 });
  const backoffMaxMs = numberFromEnv(env, 'EXPORT_BACKOFF_MAX_MS', 30 * 60_000, {
    min: backoffBaseMs,
  });
  const browser = readBrowserOptions(env);
  const exportDir = path.resolve(browser.downloadDir);
  const stateFile = path.resolve(
    env.EXPORT_STATE_FILE?.trim() || path.join(exportDir, '.export-state.json'),
  );
  return {
    uploadUrl: required('EXPORT_WEBHOOK_URL'),
    statusUrl: env.EXPORT_STATUS_WEBHOOK_URL?.trim() || '',
    token: required('EXPORT_SHARED_TOKEN'),
    exportDir,
    downloadDir: exportDir,
    stateFile,
    attempts,
    baseDelayMs,
    scheduleHour,
    scheduleMinute,
    backoffBaseMs,
    backoffMaxMs,
    browser,
    selectors: browser.selectors,
    timeouts: browser.timeouts,
    inventory: browser.inventory,
  };
}

export function dateRange(now = new Date()) {
  const parts = beijingParts(now);
  const end = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 1));
  const start = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 8));
  const fmt = (date) => date.toISOString().slice(0, 10);
  return { startDate: fmt(start), endDate: fmt(end) };
}

export async function findExportFiles(directory) {
  const names = await readdir(directory, { withFileTypes: true });
  return names
    .filter(
      (entry) => entry.isFile() && FILE_PREFIXES.some((prefix) => entry.name.startsWith(prefix)),
    )
    .map((entry) => path.join(directory, entry.name))
    .sort();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function postWithRetry(
  url,
  token,
  filePath,
  { attempts, baseDelayMs, fetchImpl = fetch, logger = console } = {},
) {
  const name = path.basename(filePath);
  const bytes = await readFile(filePath);
  const digest = createHash('sha256').update(bytes).digest('hex');
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const form = new FormData();
      form.append('file', new Blob([bytes]), name);
      form.append('fileName', name);
      form.append('source', 'auto');
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'x-bridge-token': token, 'idempotency-key': digest },
        body: form,
      });
      if (!response.ok) throw new Error(`Webhook returned HTTP ${response.status}`);
      logger.info(JSON.stringify({ event: 'upload_succeeded', fileName: name, attempt }));
      return;
    } catch (error) {
      lastError = error;
      logger.error(
        JSON.stringify({
          event: 'upload_failed',
          fileName: name,
          attempt,
          error: String(error.message || error),
        }),
      );
      if (attempt < attempts) await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

export async function runUpload(config, { fetchImpl = fetch, logger = console } = {}) {
  const files = await findExportFiles(config.exportDir);
  if (files.length === 0)
    throw new Error(`No recognized export files found in ${config.exportDir}`);
  for (const file of files) {
    await postWithRetry(config.uploadUrl, config.token, file, {
      attempts: config.attempts,
      baseDelayMs: config.baseDelayMs,
      fetchImpl,
      logger,
    });
  }
  return files.length;
}

/**
 * 状态上报统一走 n8n Webhook。status 可以是事件名或完整对象；
 * 固定带 source=auto、event、at，调用方可追加 day/range/uploadedFiles 等字段。
 */
export async function reportStatus(
  config,
  status = {},
  { fetchImpl = fetch, logger = console } = {},
) {
  if (!config.statusUrl) return;
  const base = typeof status === 'string' ? { event: status } : { ...status };
  const payload = {
    source: 'auto',
    ...base,
    event: base.event || 'export_status',
    at: base.at || new Date().toISOString(),
  };
  const response = await fetchImpl(config.statusUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-token': config.token },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`Status webhook returned HTTP ${response.status}`);
  const write = typeof logger.info === 'function' ? logger.info : logger.log;
  if (typeof write === 'function') {
    write.call(
      logger,
      JSON.stringify({
        event: 'status_reported',
        statusEvent: payload.event,
        ok: payload.ok !== false,
      }),
    );
  }
}
