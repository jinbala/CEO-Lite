import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  beijingDay,
  beijingMinutes,
  dateRange,
  nextRunAt,
  readConfig,
  reportStatus,
  runUpload,
} from './lib.mjs';

const log = (level, event, details = {}) => {
  const write = level === 'error' ? console.error : console.info;
  write(JSON.stringify({ ts: new Date().toISOString(), level, event, ...details }));
};

export async function readState(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    log('error', 'worker_state_unreadable', { file, error: String(error?.message || error) });
    return {};
  }
}

export async function writeState(file, state) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  await writeFile(temp, JSON.stringify(state, null, 2));
  await rename(temp, file);
}

export function backoffDelay(attempt, baseMs, maxMs) {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
}

const config = readConfig();
const state = await readState(config.stateFile);
let timer = null;
let running = false;
let failures = 0;

function scheduleAt(delayMs) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(
    () => {
      timer = null;
      void attemptRun('timer');
    },
    Math.max(0, delayMs),
  );
  return timer;
}

function scheduleNextDaily() {
  const target = nextRunAt(new Date(), config.scheduleHour, config.scheduleMinute);
  log('info', 'next_daily_run_scheduled', {
    target: target.toISOString(),
    waitMs: target.getTime() - Date.now(),
  });
  scheduleAt(target.getTime() - Date.now());
}

async function attemptRun(reason) {
  if (running) return;
  const now = new Date();
  const day = beijingDay(now);
  if (state.lastSuccessDay === day) {
    log('info', 'daily_run_skipped', { day, reason: 'already_succeeded' });
    scheduleNextDaily();
    return;
  }
  running = true;
  const attempt = failures + 1;
  try {
    log('info', 'daily_run_started', { day, reason, attempt });
    const range = dateRange(now);
    const uploadedFiles = await runUpload(config);
    Object.assign(state, {
      lastSuccessDay: day,
      lastSuccessAt: now.toISOString(),
      lastUploadedFiles: uploadedFiles,
      lastRange: range,
      lastError: null,
    });
    await writeState(config.stateFile, state);
    failures = 0;
    try {
      await reportStatus(config, {
        event: 'export_status',
        ok: true,
        day,
        range,
        uploadedFiles,
        attempt,
        stateFile: config.stateFile,
      });
    } catch (error) {
      log('error', 'status_report_failed', { error: String(error?.message || error) });
    }
    log('info', 'daily_run_succeeded', { day, uploadedFiles, attempt });
    scheduleNextDaily();
  } catch (error) {
    failures += 1;
    const loginRequired = error?.code === 'LOGIN_REQUIRED';
    state.lastError = String(error?.message || error);
    state.lastFailureAt = new Date().toISOString();
    await writeState(config.stateFile, state).catch((stateError) => {
      log('error', 'worker_state_write_failed', {
        error: String(stateError?.message || stateError),
      });
    });
    log('error', 'daily_run_failed', {
      day,
      attempt,
      loginRequired,
      error: String(error?.message || error),
    });
    try {
      await reportStatus(config, {
        event: 'export_status',
        ok: false,
        day,
        attempt,
        loginRequired,
        error: String(error?.message || error),
      });
    } catch (reportError) {
      log('error', 'status_report_failed', { error: String(reportError?.message || reportError) });
    }
    const delay = backoffDelay(failures, config.backoffBaseMs, config.backoffMaxMs);
    log('info', 'daily_run_retry_scheduled', { delayMs: delay, nextAttempt: failures + 1 });
    scheduleAt(delay);
  } finally {
    running = false;
  }
}

log('info', 'worker_started', {
  timezone: 'Asia/Shanghai',
  schedule: `${String(config.scheduleHour).padStart(2, '0')}:${String(config.scheduleMinute).padStart(2, '0')}`,
  stateFile: config.stateFile,
});

if (beijingMinutes(new Date()) >= config.scheduleHour * 60 + config.scheduleMinute) {
  await attemptRun('startup_catchup');
} else {
  const target = nextRunAt(new Date(), config.scheduleHour, config.scheduleMinute);
  log('info', 'startup_wait_for_schedule', {
    target: target.toISOString(),
    waitMs: target.getTime() - Date.now(),
  });
  scheduleAt(target.getTime() - Date.now());
}
