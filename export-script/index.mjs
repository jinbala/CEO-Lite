import { pathToFileURL } from 'node:url';
import { createBrowserExporter, LoginRequiredError } from './browser.mjs';
import {
  beijingMinutes,
  dateRange,
  nextRunAt,
  readConfig,
  reportStatus,
  runUpload,
} from './lib.mjs';

export { beijingMinutes, nextRunAt };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createJsonLogger({ info = console.info, error = console.error } = {}) {
  const emit = (sink, level, event, details = {}) => {
    sink(JSON.stringify({ ts: new Date().toISOString(), level, event, ...details }));
  };
  return {
    log(event, details) {
      emit(info, 'info', event, details);
    },
    info(line) {
      if (typeof line === 'string') info(line);
      else emit(info, 'info', line?.event ?? 'log', line ?? {});
    },
    error(line) {
      if (typeof line === 'string') error(line);
      else emit(error, 'error', line?.event ?? 'error', line ?? {});
    },
  };
}

/** 合并 upload 与浏览器配置；上传目录就是浏览器下载目录。 */
export function resolveRuntimeConfig(env = process.env) {
  const base = readConfig(env);
  return {
    ...base,
    exportDir: base.downloadDir,
    browser: base.browser,
  };
}

/** 状态上报走 n8n；失败只记日志，不回滚已完成的导出/上传。 */
export async function reportRunStatus(
  config,
  status,
  { fetchImpl = fetch, logger = createJsonLogger() } = {},
) {
  await reportStatus(
    config,
    { event: 'export_status', source: 'auto', ...status },
    { fetchImpl, logger },
  );
}

export async function runOnce(
  config = resolveRuntimeConfig(),
  { exporter, fetchImpl = fetch, logger = createJsonLogger() } = {},
) {
  const range = dateRange();
  const activeExporter =
    exporter ??
    createBrowserExporter({
      ...config.browser,
      downloadDir: config.downloadDir,
      logger,
    });

  logger.log('export_sync_started', {
    range,
    downloadDir: config.downloadDir,
    schedule: `${String(config.scheduleHour).padStart(2, '0')}:${String(config.scheduleMinute).padStart(2, '0')}`,
  });
  const exportResult = await activeExporter.exportAll({ dateRange: range, logger });
  const uploadedFiles = await runUpload(config, { fetchImpl, logger });
  logger.log('export_sync_uploaded', {
    uploadedFiles,
    downloadedFiles: exportResult.files.length,
  });

  try {
    await reportRunStatus(
      config,
      {
        ok: true,
        uploadedFiles,
        range,
        day: range.endDate,
        downloadedFiles: exportResult.files.length,
        inventoryZip: exportResult.inventoryZip,
        downloadDir: config.downloadDir,
      },
      { fetchImpl, logger },
    );
  } catch (error) {
    logger.error({
      event: 'status_report_failed',
      error: String(error?.message || error),
    });
  }

  return { ...exportResult, uploadedFiles, range };
}

async function main() {
  const config = resolveRuntimeConfig();
  const logger = createJsonLogger();
  const bootRun = process.argv.includes('--boot');
  const scheduleMinutes = config.scheduleHour * 60 + config.scheduleMinute;

  if (bootRun && beijingMinutes(new Date()) < scheduleMinutes) {
    const target = nextRunAt(new Date(), config.scheduleHour, config.scheduleMinute);
    logger.log('boot_wait_for_schedule', {
      target: target.toISOString(),
      waitMs: Math.max(0, target.getTime() - Date.now()),
    });
    await sleep(Math.max(0, target.getTime() - Date.now()));
  } else if (bootRun) {
    logger.log('boot_catch_up_started', { now: new Date().toISOString() });
  }

  try {
    const result = await runOnce(config, { logger });
    logger.log('export_run_completed', {
      uploadedFiles: result.uploadedFiles,
      range: result.range,
    });
  } catch (error) {
    const loginRequired = error instanceof LoginRequiredError || error?.code === 'LOGIN_REQUIRED';
    logger.error({
      event: 'export_run_failed',
      loginRequired,
      error: String(error?.message || error),
    });
    try {
      await reportRunStatus(
        config,
        { ok: false, loginRequired, error: String(error?.message || error) },
        { logger },
      );
    } catch (reportError) {
      logger.error({
        event: 'status_report_failed',
        error: String(reportError?.message || reportError),
      });
    }
    process.exitCode = 1;
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();
