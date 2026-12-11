import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBrowserExporter, createZipBuffer, LoginRequiredError } from '../browser.mjs';

class FakeDownload {
  constructor(name) {
    this.name = name;
    this.savedTo = '';
  }

  suggestedFilename() {
    return this.name;
  }

  async saveAs(target) {
    this.savedTo = target;
    await writeFile(target, `bytes:${this.name}`);
  }

  async failure() {
    return null;
  }
}

class FakePage {
  constructor({ visible = [], downloads = {} } = {}) {
    this.visible = new Set(visible);
    this.downloads = downloads;
    this.listeners = new Map();
    this.clicks = [];
    this.fills = [];
    this.visited = [];
    this.closed = false;
  }

  async $$(selector) {
    return this.visible.has(selector) ? [{}] : [];
  }

  async goto(url) {
    this.visited.push(url);
  }

  async fill(selector, value) {
    this.fills.push([selector, value]);
  }

  async click(selector) {
    this.clicks.push(selector);
    const names = this.downloads[selector] ?? [];
    if (names.length > 0) {
      queueMicrotask(() => {
        for (const name of names) this.emit('download', new FakeDownload(name));
      });
    }
  }

  on(event, handler) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(handler);
  }

  off(event, handler) {
    this.listeners.get(event)?.delete(handler);
  }

  emit(event, payload) {
    for (const handler of this.listeners.get(event) ?? []) handler(payload);
  }

  waitForEvent(event, { timeout }) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off(event, handler);
        reject(new Error(`timed out waiting for ${event}`));
      }, timeout);
      const handler = (payload) => {
        clearTimeout(timer);
        this.off(event, handler);
        resolve(payload);
      };
      this.on(event, handler);
    });
  }

  async close() {
    this.closed = true;
  }
}

function fakeBrowser(page) {
  const browser = {
    closed: false,
    async newContext() {
      return { newPage: async () => page };
    },
    async close() {
      browser.closed = true;
    },
  };
  return { browser, launch: async () => browser };
}

function listZipEntries(buffer) {
  const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const endOffset = buffer.lastIndexOf(endSignature);
  assert.ok(endOffset >= 0, 'ZIP should end with an EOCD record');
  const count = buffer.readUInt16LE(endOffset + 10);
  let offset = buffer.readUInt32LE(endOffset + 16);
  const names = [];
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    names.push(buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

test('login form or captcha stops the export with LoginRequiredError', async () => {
  const page = new FakePage({ visible: ['#login-form'] });
  const { browser, launch } = fakeBrowser(page);
  const silent = { info() {}, error() {} };
  const exporter = createBrowserExporter({
    launch,
    logger: silent,
    downloadDir: path.join(os.tmpdir(), 'unused-export'),
    selectors: {
      loggedIn: '#logged-in',
      loginForm: '#login-form',
      captcha: '#captcha',
    },
    timeouts: { loginMs: 50, pollMs: 5 },
  });

  await assert.rejects(
    exporter.exportAll({ dateRange: { startDate: '2026-12-04', endDate: '2026-12-10' } }),
    (error) => error instanceof LoginRequiredError,
  );
  assert.equal(page.closed, true);
  assert.equal(browser.closed, true);

  const captchaPage = new FakePage({ visible: ['#captcha'] });
  const captcha = fakeBrowser(captchaPage);
  const captchaExporter = createBrowserExporter({
    launch: captcha.launch,
    logger: silent,
    downloadDir: path.join(os.tmpdir(), 'unused-export'),
    selectors: {
      loggedIn: '#logged-in',
      loginForm: '#login-form',
      captcha: '#captcha',
    },
    timeouts: { loginMs: 50, pollMs: 5 },
  });
  await assert.rejects(
    captchaExporter.exportAll(),
    (error) => error instanceof LoginRequiredError && /验证码/.test(error.message),
  );
});

test('exports four file types, prefixes names and packs inventory shards into ZIP', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'export-browser-'));
  const page = new FakePage({
    visible: ['#logged-in'],
    downloads: {
      '#shop': ['店铺日汇总_2026-12-01.xlsx'],
      '#profit': ['profit-raw.xlsx'],
      '#sales': ['销量统计_2026-12-01.xlsx'],
      '#shard-1': ['inventory-1.xlsx'],
      '#shard-2': ['inventory-2.xlsx'],
    },
  });
  const { browser, launch } = fakeBrowser(page);
  const logs = [];
  const exporter = createBrowserExporter({
    launch,
    downloadDir: dir,
    loginUrl: 'https://example.invalid/login',
    selectors: {
      loggedIn: '#logged-in',
      loginForm: '#login-form',
      captcha: '#captcha',
      dateStart: '#start-date',
      dateEnd: '#end-date',
      dateSubmit: '#apply-date',
      exports: {
        shopDaily: '#shop',
        platformProfit: '#profit',
        salesStats: '#sales',
        inventory: '#inventory',
      },
    },
    inventory: {
      shardSelectors: ['#shard-1', '#shard-2'],
      zipName: '库存全量_test.zip',
    },
    timeouts: { downloadMs: 100, shardIdleMs: 20 },
    logger: {
      info: (line) => logs.push(line),
      error: (line) => logs.push(line),
    },
  });

  const range = { startDate: '2026-12-04', endDate: '2026-12-10' };
  try {
    const result = await exporter.exportAll({ dateRange: range });
    assert.equal(result.files.length, 4);
    assert.deepEqual(page.visited, ['https://example.invalid/login']);
    assert.deepEqual(page.fills, [
      ['#start-date', '2026-12-04'],
      ['#end-date', '2026-12-10'],
    ]);
    assert.deepEqual(page.clicks, [
      '#apply-date',
      '#shop',
      '#profit',
      '#sales',
      '#shard-1',
      '#shard-2',
    ]);

    for (const file of result.files) await access(file);
    assert.match(result.files[0], /店铺日汇总_2026-12-01\.xlsx$/);
    assert.match(result.files[1], /平台利润_profit-raw\.xlsx$/);
    assert.match(result.files[2], /销量统计_2026-12-01\.xlsx$/);
    assert.match(result.files[3], /库存全量_test\.zip$/);

    const zip = await readFile(result.files[3]);
    assert.deepEqual(listZipEntries(zip), ['inventory-1.xlsx', 'inventory-2.xlsx']);
    assert.equal(browser.closed, true);
    assert.equal(page.closed, true);
    assert.ok(logs.some((line) => /inventory_zip_created/.test(line)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createZipBuffer stores UTF-8 entries and rejects an empty shard list', () => {
  const zip = createZipBuffer([
    { name: '库存分片_1.xlsx', data: Buffer.from('a') },
    { name: 'nested/库存分片_2.xlsx', data: Buffer.from('b') },
  ]);
  assert.deepEqual(listZipEntries(zip), ['库存分片_1.xlsx', 'nested/库存分片_2.xlsx']);
  assert.throws(() => createZipBuffer([]), /至少需要一个分片/);
});
