import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class LoginRequiredError extends Error {
  constructor(message = '店小秘登录已过期，请在带界面的浏览器里重新登录') {
    super(message);
    this.name = 'LoginRequiredError';
    this.code = 'LOGIN_REQUIRED';
  }
}

export class ExportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExportError';
    this.code = 'EXPORT_FAILED';
  }
}

const DEFAULT_EXPORTS = {
  shopDaily: {
    label: '店铺日汇总',
    prefix: '店铺日汇总_',
    selector: 'button:has-text("店铺日汇总")',
  },
  platformProfit: {
    label: '平台利润',
    prefix: '平台利润_',
    selector: 'button:has-text("平台利润")',
  },
  salesStats: {
    label: '销量统计',
    prefix: '销量统计_',
    selector: 'button:has-text("销量统计")',
  },
  inventory: {
    label: '库存全量',
    prefix: '库存全量_',
    selector: 'button:has-text("库存全量")',
  },
};

const DEFAULT_SELECTORS = {
  loggedIn: 'text=退出登录',
  loginForm: 'input[type="password"]',
  captcha: 'text=验证码',
  dateStart: '',
  dateEnd: '',
  dateSubmit: '',
};

const EXPORT_ORDER = ['shopDaily', 'platformProfit', 'salesStats'];

function textFromEnv(env, name) {
  return env[name]?.trim() || undefined;
}

function numberFromEnv(env, name, fallback, min = 1) {
  const raw = env[name]?.trim();
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(value) || value < min) {
    throw new Error(`${name} must be a number >= ${min}`);
  }
  return value;
}

function booleanFromEnv(env, name, fallback = false) {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(raw);
}

function listFromEnv(env, name) {
  return String(env[name] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

/** 浏览器相关配置全部来自环境变量；未设置的选择器保留 Playwright 默认值。 */
export function readBrowserOptions(env = process.env) {
  return {
    downloadDir: path.resolve(
      textFromEnv(env, 'EXPORT_DOWNLOAD_DIR') || textFromEnv(env, 'EXPORT_DIR') || 'D:\\店小秘导出',
    ),
    loginUrl: textFromEnv(env, 'EXPORT_LOGIN_URL') || '',
    headless: booleanFromEnv(env, 'EXPORT_HEADLESS'),
    userDataDir: textFromEnv(env, 'EXPORT_USER_DATA_DIR') || '',
    storageState: textFromEnv(env, 'EXPORT_STORAGE_STATE') || '',
    launchOptions: {},
    timeouts: {
      navigationMs: numberFromEnv(env, 'EXPORT_NAVIGATION_TIMEOUT_MS', 60_000),
      loginMs: numberFromEnv(env, 'EXPORT_LOGIN_TIMEOUT_MS', 60_000),
      downloadMs: numberFromEnv(env, 'EXPORT_DOWNLOAD_TIMEOUT_MS', 120_000),
      shardIdleMs: numberFromEnv(env, 'EXPORT_SHARD_IDLE_MS', 5_000),
      pollMs: numberFromEnv(env, 'EXPORT_LOGIN_POLL_MS', 1_000),
    },
    selectors: {
      loggedIn: textFromEnv(env, 'EXPORT_SELECTOR_LOGGED_IN'),
      loginForm: textFromEnv(env, 'EXPORT_SELECTOR_LOGIN_FORM'),
      captcha: textFromEnv(env, 'EXPORT_SELECTOR_CAPTCHA'),
      dateStart: textFromEnv(env, 'EXPORT_SELECTOR_DATE_START'),
      dateEnd: textFromEnv(env, 'EXPORT_SELECTOR_DATE_END'),
      dateSubmit: textFromEnv(env, 'EXPORT_SELECTOR_DATE_SUBMIT'),
      exports: {
        shopDaily: textFromEnv(env, 'EXPORT_SELECTOR_SHOP_DAILY'),
        platformProfit: textFromEnv(env, 'EXPORT_SELECTOR_PLATFORM_PROFIT'),
        salesStats: textFromEnv(env, 'EXPORT_SELECTOR_SALES_STATS'),
        inventory: textFromEnv(env, 'EXPORT_SELECTOR_INVENTORY'),
      },
    },
    inventory: {
      shardSelectors: listFromEnv(env, 'EXPORT_INVENTORY_SHARD_SELECTORS'),
      maxShards: numberFromEnv(env, 'EXPORT_INVENTORY_MAX_SHARDS', 100),
      zipName: textFromEnv(env, 'EXPORT_INVENTORY_ZIP_NAME'),
    },
  };
}

function normalizeOptions(options = {}) {
  const rawSelectors = options.selectors ?? {};
  const selectorOverrides = rawSelectors.exports ?? {};
  const selectors = {
    loggedIn: rawSelectors.loggedIn || DEFAULT_SELECTORS.loggedIn,
    loginForm: rawSelectors.loginForm || DEFAULT_SELECTORS.loginForm,
    captcha: rawSelectors.captcha || DEFAULT_SELECTORS.captcha,
    dateStart: rawSelectors.dateStart ?? DEFAULT_SELECTORS.dateStart,
    dateEnd: rawSelectors.dateEnd ?? DEFAULT_SELECTORS.dateEnd,
    dateSubmit: rawSelectors.dateSubmit ?? DEFAULT_SELECTORS.dateSubmit,
  };
  const exports = {};
  for (const [key, base] of Object.entries(DEFAULT_EXPORTS)) {
    const custom = options.exports?.[key] ?? {};
    exports[key] = {
      ...base,
      ...custom,
      prefix: custom.prefix ?? base.prefix,
      selector: custom.selector || selectorOverrides[key] || base.selector,
    };
  }
  const downloadDir = path.resolve(options.downloadDir || 'D:\\店小秘导出');
  return {
    downloadDir,
    loginUrl: options.loginUrl ?? '',
    headless: options.headless ?? false,
    userDataDir: options.userDataDir ?? '',
    storageState: options.storageState ?? '',
    launchOptions: options.launchOptions ?? {},
    timeouts: {
      navigationMs: options.timeouts?.navigationMs ?? 60_000,
      loginMs: options.timeouts?.loginMs ?? 60_000,
      downloadMs: options.timeouts?.downloadMs ?? 120_000,
      shardIdleMs: options.timeouts?.shardIdleMs ?? 5_000,
      pollMs: options.timeouts?.pollMs ?? 1_000,
    },
    selectors,
    exports,
    inventory: {
      shardSelectors: options.inventory?.shardSelectors ?? [],
      maxShards: options.inventory?.maxShards ?? 100,
      zipName: options.inventory?.zipName,
    },
  };
}

async function defaultLaunch(settings) {
  const { chromium } = await import('playwright');
  const launchOptions = { headless: settings.headless, ...settings.launchOptions };
  if (settings.userDataDir) {
    const context = await chromium.launchPersistentContext(settings.userDataDir, launchOptions);
    return { browser: context, context };
  }
  const browser = await chromium.launch(launchOptions);
  const context = settings.storageState
    ? await browser.newContext({ storageState: settings.storageState })
    : await browser.newContext();
  return { browser, context };
}

async function selectorVisible(page, selector) {
  if (!selector) return false;
  const nodes = await page.$$(selector);
  return Array.isArray(nodes) && nodes.length > 0;
}

async function ensureLoggedIn(page, settings, logger) {
  if (settings.loginUrl) {
    await page.goto(settings.loginUrl, {
      waitUntil: 'domcontentloaded',
      timeout: settings.timeouts.navigationMs,
    });
  }
  const deadline = Date.now() + settings.timeouts.loginMs;
  while (Date.now() < deadline) {
    if (await selectorVisible(page, settings.selectors.loggedIn)) return;
    if (await selectorVisible(page, settings.selectors.captcha)) {
      throw new LoginRequiredError('店小秘要求验证码，请在带界面的浏览器里重新登录');
    }
    if (await selectorVisible(page, settings.selectors.loginForm)) {
      throw new LoginRequiredError();
    }
    await new Promise((resolve) => setTimeout(resolve, settings.timeouts.pollMs));
  }
  logger.error(
    JSON.stringify({ event: 'login_state_unknown', timeoutMs: settings.timeouts.loginMs }),
  );
  throw new LoginRequiredError('未能确认店小秘登录状态，请重新登录后再试');
}

async function fillDateRange(page, range, settings) {
  if (!range) return;
  if (settings.selectors.dateStart) {
    await page.fill(settings.selectors.dateStart, range.startDate);
  }
  if (settings.selectors.dateEnd) {
    await page.fill(settings.selectors.dateEnd, range.endDate);
  }
  if (settings.selectors.dateSubmit) {
    await page.click(settings.selectors.dateSubmit);
  }
}

function sanitizeFileName(name) {
  const cleaned = [...String(name)]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code < 32 || '<>:"|?*'.includes(char) ? '_' : char;
    })
    .join('');
  return cleaned.split(/[\\/]/).pop().trim() || 'export.xlsx';
}

function suggestedName(download, fallback) {
  const name = download.suggestedFilename?.();
  return sanitizeFileName(name || fallback);
}

async function saveDownload(download, directory, prefix, fallbackName) {
  let name = suggestedName(download, fallbackName);
  if (!path.extname(name)) name += '.xlsx';
  if (prefix && !name.startsWith(prefix)) name = `${prefix}${name}`;
  const target = path.join(directory, name);
  await mkdir(directory, { recursive: true });
  await download.saveAs(target);
  const failure = typeof download.failure === 'function' ? await download.failure() : null;
  if (failure) throw new ExportError(`下载失败：${failure}`);
  return { path: target, name };
}

async function clickAndDownload(page, selector, timeoutMs) {
  const downloadPromise = page.waitForEvent('download', { timeout: timeoutMs });
  try {
    await page.click(selector);
  } catch (error) {
    await downloadPromise.catch(() => {});
    throw error;
  }
  return downloadPromise;
}

function collectDownloads(page, selector, { maxShards, firstTimeoutMs, idleMs }) {
  return new Promise((resolve, reject) => {
    const downloads = [];
    let idleTimer = null;
    let settled = false;

    const cleanup = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (typeof page.off === 'function') page.off('download', onDownload);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(downloads);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onDownload = (download) => {
      downloads.push(download);
      if (downloads.length >= maxShards) {
        finish();
        return;
      }
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(finish, idleMs);
    };

    page.on('download', onDownload);
    idleTimer = setTimeout(() => {
      if (downloads.length === 0) {
        fail(new ExportError(`等待库存分片下载超时（${firstTimeoutMs}ms）`));
      } else {
        finish();
      }
    }, firstTimeoutMs);

    Promise.resolve()
      .then(() => page.click(selector))
      .catch(fail);
  });
}

async function exportInventory(page, range, settings, logger) {
  const spec = settings.exports.inventory;
  if (spec.url) {
    await page.goto(spec.url, {
      waitUntil: 'domcontentloaded',
      timeout: settings.timeouts.navigationMs,
    });
  }

  const tempDir = path.join(settings.downloadDir, `.shards-${process.pid}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });
  try {
    const shards = [];
    const shardSelectors = settings.inventory.shardSelectors ?? [];
    if (shardSelectors.length > 0) {
      for (const [index, selector] of shardSelectors.entries()) {
        const download = await clickAndDownload(page, selector, settings.timeouts.downloadMs);
        shards.push(await saveDownload(download, tempDir, '', `库存分片_${index + 1}.xlsx`));
      }
    } else {
      const downloads = await collectDownloads(page, spec.selector, {
        maxShards: settings.inventory.maxShards,
        firstTimeoutMs: settings.timeouts.downloadMs,
        idleMs: settings.timeouts.shardIdleMs,
      });
      for (const [index, download] of downloads.entries()) {
        shards.push(await saveDownload(download, tempDir, '', `库存分片_${index + 1}.xlsx`));
      }
    }
    if (shards.length === 0) throw new ExportError('没有下载到任何库存分片');

    const zipNameSetting = settings.inventory.zipName;
    const defaultZipName = `库存全量_${range?.startDate ?? 'export'}_${range?.endDate ?? 'latest'}.zip`;
    const zipName =
      (typeof zipNameSetting === 'function' ? zipNameSetting({ range }) : zipNameSetting) ||
      defaultZipName;
    const zipPath = path.join(settings.downloadDir, sanitizeFileName(zipName));
    const entries = [];
    for (const shard of shards) {
      entries.push({ name: shard.name, data: await readFile(shard.path) });
    }
    await writeFile(zipPath, createZipBuffer(entries));
    logger.info(
      JSON.stringify({
        event: 'inventory_zip_created',
        zipPath,
        shards: entries.map((entry) => entry.name),
      }),
    );
    return { zipPath, shards: shards.map((shard) => shard.path) };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * Playwright 适配器。launch 可注入，默认在调用时才 import('playwright')，
 * 因此 package.json 不需要新增依赖，测试也不会真正启动浏览器。
 */
export function createBrowserExporter(options = {}) {
  const settings = normalizeOptions(options);
  const launch = options.launch ?? (() => defaultLaunch(settings));
  const logger = options.logger ?? console;

  return {
    settings,
    async exportAll({ dateRange: range = null, logger: activeLogger = logger } = {}) {
      await mkdir(settings.downloadDir, { recursive: true });
      const launched = await launch();
      const browser = launched?.browser ?? launched;
      const context =
        launched?.context ??
        (typeof browser?.contexts === 'function' ? browser.contexts()[0] : undefined) ??
        (await browser.newContext());
      const page = launched?.page ?? (await context.newPage());
      const files = [];
      try {
        activeLogger.info(
          JSON.stringify({
            event: 'browser_export_started',
            downloadDir: settings.downloadDir,
            range,
          }),
        );
        await ensureLoggedIn(page, settings, activeLogger);
        await fillDateRange(page, range, settings);
        for (const key of EXPORT_ORDER) {
          const spec = settings.exports[key];
          if (spec.url) {
            await page.goto(spec.url, {
              waitUntil: 'domcontentloaded',
              timeout: settings.timeouts.navigationMs,
            });
          }
          const download = await clickAndDownload(
            page,
            spec.selector,
            settings.timeouts.downloadMs,
          );
          const saved = await saveDownload(
            download,
            settings.downloadDir,
            spec.prefix,
            `${spec.prefix}${Date.now()}.xlsx`,
          );
          files.push(saved.path);
          activeLogger.info(
            JSON.stringify({ event: 'export_file_downloaded', type: key, file: saved.path }),
          );
        }
        const inventory = await exportInventory(page, range, settings, activeLogger);
        files.push(inventory.zipPath);
        activeLogger.info(
          JSON.stringify({ event: 'browser_export_finished', files: files.length }),
        );
        return {
          files,
          inventoryZip: inventory.zipPath,
          shards: inventory.shards,
          dateRange: range,
        };
      } finally {
        try {
          if (typeof page.close === 'function') await page.close();
        } catch {
          // 关闭页面失败不影响已下载文件。
        }
        try {
          if (typeof browser?.close === 'function') await browser.close();
        } catch {
          // 关闭浏览器失败不影响已下载文件。
        }
      }
    },
  };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let value = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    value = CRC_TABLE[(value ^ buffer[index]) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function dosTimestamp(date = new Date()) {
  const year = Math.max(date.getFullYear(), 1980);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** 生成 store 模式 ZIP（XLSX 本身已压缩，不再二次压缩）。 */
export function createZipBuffer(entries, { date = new Date() } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ExportError('库存 ZIP 至少需要一个分片');
  }
  const { time, date: dosDate } = dosTimestamp(date);
  const chunks = [];
  const centralDirectory = [];
  let offset = 0;

  for (const entry of entries) {
    const name = String(entry.name).replace(/\\/g, '/');
    const nameBuffer = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '');
    if (nameBuffer.length > 0xffff || data.length > 0xffffffff) {
      throw new ExportError(`库存分片过大或文件名过长：${name}`);
    }
    const checksum = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuffer, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralDirectory.push(central, nameBuffer);

    offset += local.length + nameBuffer.length + data.length;
  }

  const centralBuffer = Buffer.concat(centralDirectory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuffer, end]);
}
