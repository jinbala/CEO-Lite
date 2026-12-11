import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { AppConfig, ColumnSpec } from '../../compute/src/core/config.js';
import { AppError } from '../../compute/src/core/errors.js';
import type { BitableRecord } from '../../compute/src/core/feishu/bitable.js';
import { createLogger } from '../../compute/src/core/logger.js';
import type { KvStore, StateEntry } from '../../compute/src/core/state/store.js';
import type { FieldValue, RestockParams } from '../../compute/src/core/types.js';
import {
  createApp,
  type ServerDeps,
  SNAPSHOT_KEY,
  type TableClient,
  USAGE_STATE_KEY,
} from '../../compute/src/server/app.js';

const AUTH = { authorization: 'Bearer test-token', 'content-type': 'application/json' };

const TABLE_IDS: Record<string, string> = {
  product_master: 'tbl-master',
  skc_inventory: 'tbl-inv',
  focus_sku: 'tbl-focus',
  shop_daily: 'tbl-shop',
  platform_profit: 'tbl-profit',
  sales_stats: 'tbl-sales',
  activity_log: 'tbl-activity',
  import_log: 'tbl-log',
  model_usage: 'tbl-usage',
  weekly_archive: 'tbl-weekly',
  restock_params: 'tbl-params',
};

const PARAMS: RestockParams = {
  salesWindowDays: 7,
  restockCycleDays: 10,
  safetyDays: 3,
  hotSalesThreshold: 10,
  stableLowerBound: 7,
  observeLowerBound: 3,
  hotStockDays: 4,
  stableStockDays: 3,
  qualityRiskReviewCount: 5,
  qualityRiskRating: 4,
  qualityRiskReviewCountInclusive: true,
  overstockSellDays: 45,
  newProductExemptDays: 14,
  growthCart7d: 5,
  growthCartRatio: 0.3,
  staleStockDays: 7,
  maxMessageItems: 20,
  restockTaskDeadline: '18:00',
};

function makeConfig(
  options: {
    tableIds?: Record<string, string>;
    token?: string;
    columns?: Record<string, ColumnSpec>;
  } = {},
): AppConfig {
  const app = { id: '', secret: '' };
  return {
    configDir: '.',
    env: {
      nodeEnv: 'test',
      logLevel: 'error',
      dataDir: '.',
      computeHost: '127.0.0.1',
      computePort: 0,
      computeAuthToken: options.token ?? 'test-token',
      n8nBridgeWebhookUrl: '',
      n8nTimeoutMs: 5000,
      ownerOpenIds: [],
      ownerOpenIdS: '',
      restockChatId: '',
      taskListGuid: '',
      knowledgeSpaceId: '',
      feishuDocBaseUrl: 'https://feishu.cn',
      feishuApps: { A: app, B: app, C: app, S: app },
      bitableAppToken: 'app-token',
      tableIds: options.tableIds ?? TABLE_IDS,
      alertWebhookUrl: '',
    },
    params: PARAMS,
    paramVersion: 'test0001',
    fileSchemas: {
      types: [
        {
          id: 'shopDaily',
          label: '店铺日汇总',
          prefix: '店铺日汇总_',
          uniqueKey: ['date'],
          columns: options.columns ?? {},
          requiredFields: [],
        },
      ],
    },
    roles: [],
  };
}

class MemoryStore implements KvStore {
  readonly map = new Map<string, StateEntry>();
  constructor(private readonly events: string[]) {}
  async get<T>(key: string): Promise<StateEntry<T> | null> {
    return (this.map.get(key) as StateEntry<T> | undefined) ?? null;
  }
  async put<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    this.events.push(`put:${key}`);
    this.map.set(key, {
      value,
      expiresAt: typeof ttlSeconds === 'number' ? ttlSeconds : null,
      updatedAt: 0,
    });
  }
  async delete(key: string): Promise<boolean> {
    return this.map.delete(key);
  }
  async compareAndSwap<T>(
    key: string,
    expected: T,
    next: T,
    ttlSeconds?: number,
  ): Promise<boolean> {
    const current = this.map.get(key);
    if (current === undefined || JSON.stringify(current.value) !== JSON.stringify(expected)) {
      return false;
    }
    await this.put(key, next, ttlSeconds);
    return true;
  }
  async putIfAbsent<T>(key: string, value: T, ttlSeconds?: number): Promise<boolean> {
    if (this.map.has(key)) {
      return false;
    }
    this.events.push(`putIfAbsent:${key}`);
    this.map.set(key, {
      value,
      expiresAt: typeof ttlSeconds === 'number' ? ttlSeconds : null,
      updatedAt: 0,
    });
    return true;
  }
  async list<T>(
    prefix: string,
  ): Promise<Array<{ key: string; value: T; expiresAt: number | null }>> {
    return [...this.map.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, entry]) => ({ key, value: entry.value as T, expiresAt: entry.expiresAt }));
  }
  async sweep(): Promise<number> {
    return 0;
  }
}

class FakeBitable implements TableClient {
  readonly tables = new Map<string, BitableRecord[]>();
  readonly upserts: Array<{
    tableId: string;
    rows: Array<Record<string, FieldValue | undefined>>;
    keyFields: string[];
  }> = [];
  failCreate = false;
  readError: AppError | null = null;
  constructor(private readonly events: string[]) {}
  async readAll(tableId: string): Promise<BitableRecord[]> {
    if (this.readError !== null) {
      throw this.readError;
    }
    return this.tables.get(tableId) ?? [];
  }
  async batchCreate(
    tableId: string,
    rows: Array<Record<string, FieldValue | undefined>>,
  ): Promise<number> {
    if (this.failCreate) {
      throw new AppError('internal', '写入失败');
    }
    this.events.push(`create:${tableId}`);
    const existing = this.tables.get(tableId) ?? [];
    const created = rows.map((fields, index) => ({
      recordId: `${tableId}-new-${index}`,
      fields,
    }));
    this.tables.set(tableId, [...existing, ...created]);
    return rows.length;
  }
  async batchUpdate(): Promise<number> {
    return 0;
  }
  async batchDelete(tableId: string, recordIds: string[]): Promise<number> {
    this.events.push(`delete:${tableId}`);
    const remaining = (this.tables.get(tableId) ?? []).filter(
      (record) => !recordIds.includes(record.recordId),
    );
    this.tables.set(tableId, remaining);
    return recordIds.length;
  }
  async upsert(
    tableId: string,
    rows: Array<Record<string, FieldValue | undefined>>,
    keyFields: string[],
  ): Promise<{ created: number; updated: number }> {
    this.events.push(`upsert:${tableId}`);
    this.upserts.push({ tableId, rows, keyFields });
    return { created: rows.length, updated: 0 };
  }
}

interface Harness {
  base: string;
  store: MemoryStore;
  events: string[];
  bitable: FakeBitable;
  close: () => Promise<void>;
  request: (
    pathname: string,
    init?: RequestInit,
  ) => Promise<{ status: number; body: Record<string, unknown> }>;
}

async function start(
  options: {
    tableIds?: Record<string, string>;
    token?: string;
    columns?: Record<string, ColumnSpec>;
  } = {},
): Promise<Harness> {
  const events: string[] = [];
  const store = new MemoryStore(events);
  const bitable = new FakeBitable(events);
  const deps: ServerDeps = {
    config: makeConfig(options),
    store,
    tokenCache: { get: async () => 'fake-tenant-token' },
    bitableFor: () => bitable,
    snapshotStore: {
      save: async (table: string) => {
        events.push(`snapshot:${table}`);
        return `${table}.json`;
      },
    },
    clock: () => new Date('2026-12-10T02:00:00.000Z'),
    logger: createLogger({ module: 'test', level: 'error', sink: () => undefined }),
    version: 'test',
    parseImport: async () => ({
      ok: true,
      typeId: 'shopDaily',
      exportDate: '2026-12-01',
      rows: [{ date: '2026-12-01', orders: 10 }],
      report: { ok: true, issues: [] },
      contentHash: 'hash-1',
    }),
    parseInventory: async () => ({
      snapshotDate: '2026-12-10',
      skuCount: 2,
      skcCount: 1,
      aggregates: [
        {
          skc: 'S1',
          skcCode: null,
          productName: '商品一',
          shop: '店铺一',
          platformStock: 5,
          sales7d: 70,
          sales30d: 300,
          dailySales: 10,
          sellableDays: 0.5,
          outOfStockQty: 0,
          platformSuggestedStock: 0,
          rating: 4.8,
          reviewCount: 10,
          listedDays: 30,
          cart7d: 0,
          cartTotal: 0,
          dataComplete: true,
          missingFields: [],
          skuCount: 2,
        },
      ],
      focusRows: [],
      report: { ok: true, issues: [] },
    }),
  };
  const app = createApp(deps);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base,
    store,
    events,
    bitable,
    close: app.close,
    request: async (pathname, init = {}) => {
      const response = await fetch(`${base}${pathname}`, init);
      const body = (await response.json()) as Record<string, unknown>;
      return { status: response.status, body };
    },
  };
}

function post(body: unknown): RequestInit {
  return { method: 'POST', headers: AUTH, body: JSON.stringify(body) };
}

function errorOf(body: Record<string, unknown>): { code: string; message: string } {
  return body['error'] as { code: string; message: string };
}

describe('鉴权与健康检查', () => {
  it('GET /healthz 免鉴权', async () => {
    const harness = await start();
    try {
      const { status, body } = await harness.request('/healthz');
      expect(status).toBe(200);
      expect(body['ok']).toBe(true);
      expect(body['snapshotId']).toBeNull();
      expect(body['version']).toBe('test');
    } finally {
      await harness.close();
    }
  });

  it('缺少口令返回 401', async () => {
    const harness = await start();
    try {
      const response = await fetch(`${harness.base}/state/get`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'k' }),
      });
      expect(response.status).toBe(401);
      expect(errorOf((await response.json()) as Record<string, unknown>).code).toBe('unauthorized');
    } finally {
      await harness.close();
    }
  });

  it('错口令返回 401', async () => {
    const harness = await start();
    try {
      const response = await fetch(`${harness.base}/state/get`, {
        method: 'POST',
        headers: { authorization: 'Bearer wrong-token', 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'k' }),
      });
      expect(response.status).toBe(401);
    } finally {
      await harness.close();
    }
  });

  it('没有配置口令时拒绝启动（G-03）', () => {
    expect(() =>
      createApp({
        config: makeConfig({ token: '   ' }),
        store: new MemoryStore([]),
        tokenCache: { get: async () => 'x' },
        bitableFor: () => new FakeBitable([]),
        snapshotStore: { save: async () => 'x' },
        clock: () => new Date(),
        logger: createLogger({ module: 'test', level: 'error', sink: () => undefined }),
      }),
    ).toThrow(/COMPUTE_AUTH_TOKEN/);
  });
});

describe('导入与库存', () => {
  it('POST /import/parse 成功并写导入记录', async () => {
    const harness = await start();
    try {
      const { status, body } = await harness.request(
        '/import/parse',
        post({
          fileName: '店铺日汇总_20261201.xlsx',
          contentBase64: Buffer.from('demo').toString('base64'),
          source: 'manual',
        }),
      );
      expect(status).toBe(200);
      expect(body['ok']).toBe(true);
      expect(body['created']).toBe(1);
      expect(harness.events).toContain('upsert:tbl-shop');
      expect(harness.events).toContain('create:tbl-log');
    } finally {
      await harness.close();
    }
  });

  it('POST /import/parse 参数缺失返回 400 并给字段路径', async () => {
    const harness = await start();
    try {
      const { status, body } = await harness.request(
        '/import/parse',
        post({ fileName: 'x.xlsx', source: 'manual' }),
      );
      expect(status).toBe(400);
      expect(errorOf(body).code).toBe('bad_request');
      const fields = (errorOf(body) as unknown as { fields: Array<{ path: string }> }).fields;
      expect(fields.map((field) => field.path)).toContain('contentBase64');
    } finally {
      await harness.close();
    }
  });

  it('导入写表用中文列名（与读回、配置里的列名一致）', async () => {
    const harness = await start({
      columns: {
        日期: { field: 'date', type: 'date' },
        订单量: { field: 'orders', type: 'integer' },
      },
    });
    try {
      const { status } = await harness.request(
        '/import/parse',
        post({
          fileName: '店铺日汇总_20261201.xlsx',
          contentBase64: 'ZGVtbw==',
          source: 'auto',
        }),
      );
      expect(status).toBe(200);
      const upsert = harness.bitable.upserts[0];
      expect(upsert?.tableId).toBe('tbl-shop');
      expect(upsert?.keyFields).toEqual(['日期']);
      expect(upsert?.rows[0]).toEqual({ 日期: '2026-12-01', 订单量: 10 });
    } finally {
      await harness.close();
    }
  });

  it('缺表 ID 返回 400 并说明缺哪个', async () => {
    const harness = await start({ tableIds: { ...TABLE_IDS, shop_daily: '' } });
    try {
      const { status, body } = await harness.request(
        '/import/parse',
        post({
          fileName: '店铺日汇总_20261201.xlsx',
          contentBase64: 'ZGVtbw==',
          source: 'auto',
        }),
      );
      expect(status).toBe(400);
      expect(errorOf(body).message).toContain('SHOP_DAILY');
    } finally {
      await harness.close();
    }
  });

  it('库存替换顺序：先写新行、再切快照、再删旧行', async () => {
    const harness = await start();
    try {
      harness.bitable.tables.set('tbl-inv', [{ recordId: 'old-1', fields: {} }]);
      harness.bitable.tables.set('tbl-focus', [{ recordId: 'old-2', fields: {} }]);
      harness.events.length = 0;
      const { status, body } = await harness.request(
        '/inventory/summarize',
        post({ zipBase64: 'emlw', source: 'auto' }),
      );
      expect(status).toBe(200);
      expect(body['ok']).toBe(true);
      const created = harness.events.indexOf('create:tbl-inv');
      const switched = harness.events.indexOf(`put:${SNAPSHOT_KEY}`);
      const deleted = harness.events.indexOf('delete:tbl-inv');
      expect(created).toBeGreaterThanOrEqual(0);
      expect(switched).toBeGreaterThan(created);
      expect(deleted).toBeGreaterThan(switched);
    } finally {
      await harness.close();
    }
  });

  it('库存汇总写表用中文列名（T-02 读回时才认得）', async () => {
    const harness = await start();
    try {
      const { status } = await harness.request(
        '/inventory/summarize',
        post({ zipBase64: 'emlw', source: 'auto' }),
      );
      expect(status).toBe(200);
      const rows = harness.bitable.tables.get('tbl-inv') ?? [];
      expect(rows[0]?.fields).toMatchObject({
        SKC: 'S1',
        产品名称: '商品一',
        平台库存: 5,
        '7天销量合计': 70,
        数据不全: '否',
        快照日期: '2026-12-10',
      });
      expect(rows[0]?.fields).not.toHaveProperty('skc');
    } finally {
      await harness.close();
    }
  });

  it('库存写入失败时 currentSnapshotId 不变', async () => {
    const harness = await start();
    try {
      await harness.store.put(SNAPSHOT_KEY, 'snap-old');
      harness.bitable.failCreate = true;
      harness.events.length = 0;
      const { status } = await harness.request(
        '/inventory/summarize',
        post({ zipBase64: 'emlw', source: 'auto' }),
      );
      expect(status).toBe(500);
      const entry = await harness.store.get<string>(SNAPSHOT_KEY);
      expect(entry?.value).toBe('snap-old');
      expect(harness.events).not.toContain(`put:${SNAPSHOT_KEY}`);
    } finally {
      await harness.close();
    }
  });
});

describe('补货与周报', () => {
  it('POST /restock/calc 返回补货清单', async () => {
    const harness = await start();
    try {
      await harness.store.put('inventory.snapshotDate', '2026-12-10');
      harness.bitable.tables.set('tbl-inv', [
        {
          recordId: 'r1',
          fields: {
            SKC: 'S1',
            产品名称: '商品一',
            店铺: '店铺一',
            平台库存: 5,
            '7天销量合计': 70,
            '30天销量合计': 300,
            可售天数: 0.5,
            缺货数量合计: 0,
            评分: 4.8,
            评论数: 10,
            上架天数: 30,
            '7日加购数': 0,
            累计加购数: 0,
          },
        },
      ]);
      const { status, body } = await harness.request(
        '/restock/calc',
        post({ today: '2026-12-10' }),
      );
      expect(status).toBe(200);
      expect(body['expired']).toBe(false);
      expect((body['items'] as unknown[]).length).toBe(1);
    } finally {
      await harness.close();
    }
  });

  it('POST /restock/calc 日期格式错误返回 400', async () => {
    const harness = await start();
    try {
      const { status, body } = await harness.request(
        '/restock/calc',
        post({ today: '2026/12/10' }),
      );
      expect(status).toBe(400);
      expect(errorOf(body).code).toBe('bad_request');
    } finally {
      await harness.close();
    }
  });

  it('POST /weekly/numbers 汇总门店数字', async () => {
    const harness = await start();
    try {
      harness.bitable.tables.set('tbl-shop', [
        {
          recordId: 'd1',
          fields: { 日期: '2026-12-01', 订单量: 10, 付款总金额: 100, 退款金额: 5 },
        },
      ]);
      const { status, body } = await harness.request(
        '/weekly/numbers',
        post({ from: '2026-11-30', to: '2026-12-06' }),
      );
      expect(status).toBe(200);
      expect(body['orders']).toBe(10);
      expect(body['paidAmount']).toBe(100);
    } finally {
      await harness.close();
    }
  });
});

describe('用量与状态', () => {
  it('POST /usage/record 记账并写 T-09', async () => {
    const harness = await start();
    try {
      const { status, body } = await harness.request(
        '/usage/record',
        post({
          usage: { promptCacheHitTokens: 0, promptCacheMissTokens: 1000, outputTokens: 100 },
          kind: 'chat',
          at: '2026-12-10T02:00:00.000Z',
        }),
      );
      expect(status).toBe(200);
      expect((body['decision'] as { allowed: boolean }).allowed).toBe(true);
      expect(harness.events).toContain('create:tbl-usage');
      expect(harness.events).toContain(`put:${USAGE_STATE_KEY}`);
    } finally {
      await harness.close();
    }
  });

  it('POST /usage/record 当日次数超限返回拒绝', async () => {
    const harness = await start();
    try {
      await harness.store.put(USAGE_STATE_KEY, {
        day: '2026-12-10',
        dailyCount: 150,
        month: '2026-12',
        monthlyCost: 10,
      });
      const { status, body } = await harness.request(
        '/usage/record',
        post({
          usage: { promptCacheHitTokens: 0, promptCacheMissTokens: 1000, outputTokens: 100 },
          kind: 'chat',
          at: '2026-12-10T02:00:00.000Z',
        }),
      );
      expect(status).toBe(200);
      const decision = body['decision'] as { allowed: boolean; reason: string };
      expect(decision.allowed).toBe(false);
      expect(decision.reason).toBe('dailyLimit');
    } finally {
      await harness.close();
    }
  });

  it('状态 get/put/delete 往返，缺失返回 404', async () => {
    const harness = await start();
    try {
      const put = await harness.request(
        '/state/put',
        post({ key: 'chat.history', value: { turns: 2 }, ttlSeconds: 60 }),
      );
      expect(put.status).toBe(200);
      const got = await harness.request('/state/get', post({ key: 'chat.history' }));
      expect(got.status).toBe(200);
      expect(got.body['value']).toEqual({ turns: 2 });
      const deleted = await harness.request('/state/delete', post({ key: 'chat.history' }));
      expect(deleted.body['deleted']).toBe(true);
      const missing = await harness.request('/state/get', post({ key: 'chat.history' }));
      expect(missing.status).toBe(404);
      expect(errorOf(missing.body).code).toBe('not_found');
    } finally {
      await harness.close();
    }
  });

  it('状态 CAS 冲突返回 409', async () => {
    const harness = await start();
    try {
      await harness.request('/state/put', post({ key: 'confirm.c1', value: 'pending' }));
      const conflict = await harness.request(
        '/state/put',
        post({ key: 'confirm.c1', value: 'confirmed', expected: 'other' }),
      );
      expect(conflict.status).toBe(409);
      expect(errorOf(conflict.body).code).toBe('conflict');
    } finally {
      await harness.close();
    }
  });

  it('state/put-if-absent 只认第一次（事件去重）', async () => {
    const harness = await start();
    try {
      const first = await harness.request(
        '/state/put-if-absent',
        post({ key: 'event.e1', value: { at: 'x' }, ttlSeconds: 600 }),
      );
      expect(first.status).toBe(200);
      expect(first.body['created']).toBe(true);
      const second = await harness.request(
        '/state/put-if-absent',
        post({ key: 'event.e1', value: { at: 'y' }, ttlSeconds: 600 }),
      );
      expect(second.body['created']).toBe(false);
    } finally {
      await harness.close();
    }
  });

  it('state/list 只返回前缀匹配的条目', async () => {
    const harness = await start();
    try {
      await harness.request('/state/put', post({ key: 'confirm.a', value: { status: 'pending' } }));
      await harness.request('/state/put', post({ key: 'confirm.b', value: { status: 'pending' } }));
      await harness.request('/state/put', post({ key: 'other.c', value: { status: 'pending' } }));
      const listed = await harness.request('/state/list', post({ prefix: 'confirm.' }));
      expect(listed.status).toBe(200);
      expect(listed.body['count']).toBe(2);
      const keys = (listed.body['items'] as Array<{ key: string }>).map((item) => item.key).sort();
      expect(keys).toEqual(['confirm.a', 'confirm.b']);
    } finally {
      await harness.close();
    }
  });
});

describe('令牌、表格与错误映射', () => {
  it('GET /feishu/token 返回令牌', async () => {
    const harness = await start();
    try {
      const response = await fetch(`${harness.base}/feishu/token?app=A`, { headers: AUTH });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body['token']).toBe('fake-tenant-token');
    } finally {
      await harness.close();
    }
  });

  it('GET /feishu/token 应用编号非法返回 400', async () => {
    const harness = await start();
    try {
      const response = await fetch(`${harness.base}/feishu/token?app=Z`, { headers: AUTH });
      expect(response.status).toBe(400);
    } finally {
      await harness.close();
    }
  });

  it('POST /bitable/read 与 /bitable/append 走统一客户端', async () => {
    const harness = await start();
    try {
      const read = await harness.request('/bitable/read', post({ table: 'shop_daily' }));
      expect(read.status).toBe(200);
      expect(read.body['records']).toEqual([]);
      const append = await harness.request(
        '/bitable/append',
        post({ table: 'shop_daily', rows: [{ date: '2026-12-02' }] }),
      );
      expect(append.status).toBe(200);
      expect(append.body['created']).toBe(1);
    } finally {
      await harness.close();
    }
  });

  it('POST /bitable/upsert 缺 keyFields 返回 400', async () => {
    const harness = await start();
    try {
      const { status, body } = await harness.request(
        '/bitable/upsert',
        post({ table: 'shop_daily', rows: [{ date: '2026-12-02' }] }),
      );
      expect(status).toBe(400);
      expect(errorOf(body).code).toBe('bad_request');
    } finally {
      await harness.close();
    }
  });

  it('上游失败映射为 502，未知路由映射为 404', async () => {
    const harness = await start();
    try {
      harness.bitable.readError = new AppError('upstream_failed', '飞书接口失败');
      const upstream = await harness.request('/bitable/read', post({ table: 'shop_daily' }));
      expect(upstream.status).toBe(502);
      expect(errorOf(upstream.body).code).toBe('upstream_failed');
      const missing = await harness.request('/nope', post({}));
      expect(missing.status).toBe(404);
    } finally {
      await harness.close();
    }
  });
});
