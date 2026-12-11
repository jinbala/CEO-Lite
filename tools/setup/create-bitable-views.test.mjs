import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createViews, VIEW_SPECS } from './create-bitable-views.mjs';

const BASE_URL = 'https://open.feishu.test';
const APP_TOKEN = 'app_fixture';
const TABLE_IDS = {
  TABLE_SKC_INVENTORY: 'tbl_inventory',
  TABLE_SHOP_DAILY: 'tbl_shop',
  TABLE_IMPORT_LOG: 'tbl_import_log',
};

/** 记录请求的假 fetch；existingByTable 控制每个表已有视图。 */
function fakeFetch({ existingByTable = {}, failOnPost = null, hasMoreFirstPage = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    });
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/');
    const tableId = parts[parts.indexOf('tables') + 1];
    if (init.method === 'GET') {
      const names = existingByTable[tableId] ?? [];
      const pageToken = parsed.searchParams.get('page_token');
      const page = pageToken === null ? 0 : Number(pageToken);
      if (hasMoreFirstPage && page === 0) {
        return {
          json: async () => ({
            code: 0,
            data: {
              items: [{ view_name: names[0] ?? '默认视图' }],
              has_more: true,
              page_token: '1',
            },
          }),
        };
      }
      return {
        json: async () => ({
          code: 0,
          data: { items: names.map((name) => ({ view_name: name })), has_more: false },
        }),
      };
    }
    if (failOnPost !== null && url.includes(failOnPost)) {
      return { json: async () => ({ code: 1254001, msg: 'fixture failure' }) };
    }
    return { json: async () => ({ code: 0, data: { view: { view_id: `vew_${calls.length}` } } }) };
  };
  return { fetchImpl, calls };
}

test('creates one grid view per spec with the documented request shape', async () => {
  const { fetchImpl, calls } = fakeFetch();
  const result = await createViews({
    fetchImpl,
    baseUrl: BASE_URL,
    token: 't-fixture',
    appToken: APP_TOKEN,
    tableIds: TABLE_IDS,
  });

  assert.deepEqual(
    result.created.map((item) => item.name),
    ['今日补货', '今天', '本周', '失败项'],
  );
  const posts = calls.filter((call) => call.method === 'POST');
  assert.equal(posts.length, 4);
  assert.equal(
    posts[0].url,
    `${BASE_URL}/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/tbl_inventory/views`,
  );
  assert.deepEqual(posts[0].body, { view_name: '今日补货', view_type: 'grid' });
  assert.deepEqual(posts[3].body, { view_name: '失败项', view_type: 'grid' });
  assert.equal(
    posts[3].url,
    `${BASE_URL}/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/tbl_import_log/views`,
  );
  // 四个视图分布在三张表上：同一张表的视图列表只取一次，不为每个视图重复请求。
  const gets = calls.filter((call) => call.method === 'GET');
  assert.equal(gets.length, 3);
  assert.match(gets[0].url, /page_size=100/);
});

test('sends the bearer token and json content type on every request', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers });
    return { json: async () => ({ code: 0, data: { items: [] } }) };
  };
  await createViews({
    fetchImpl,
    baseUrl: BASE_URL,
    token: 't-fixture',
    appToken: APP_TOKEN,
    tableIds: TABLE_IDS,
  });
  for (const item of seen) {
    assert.equal(item.headers.authorization, 'Bearer t-fixture');
    assert.match(item.headers['content-type'], /application\/json/);
  }
});

test('skips views that already exist and never recreates them', async () => {
  const { fetchImpl, calls } = fakeFetch({
    existingByTable: { tbl_shop: ['今天', '本周'], tbl_inventory: ['今日补货'] },
  });
  const result = await createViews({
    fetchImpl,
    baseUrl: BASE_URL,
    token: 't-fixture',
    appToken: APP_TOKEN,
    tableIds: TABLE_IDS,
  });
  assert.deepEqual(
    result.skipped.map((item) => item.name),
    ['今日补货', '今天', '本周'],
  );
  assert.deepEqual(
    result.created.map((item) => item.name),
    ['失败项'],
  );
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1);
});

test('follows pagination when listing existing views', async () => {
  const { fetchImpl, calls } = fakeFetch({ hasMoreFirstPage: true });
  await createViews({
    fetchImpl,
    baseUrl: BASE_URL,
    token: 't-fixture',
    appToken: APP_TOKEN,
    tableIds: TABLE_IDS,
  });
  const gets = calls.filter((call) => call.method === 'GET');
  // 三张表，每张两页。
  assert.equal(gets.length, 6);
  const shopGets = gets.filter((call) => call.url.includes('/tables/tbl_shop/'));
  assert.equal(shopGets.length, 2);
  assert.doesNotMatch(shopGets[0].url, /page_token/);
  assert.match(shopGets[1].url, /page_token=1/);
});

test('rejects a missing table id before calling the API', async () => {
  const { fetchImpl, calls } = fakeFetch();
  await assert.rejects(
    createViews({
      fetchImpl,
      baseUrl: BASE_URL,
      token: 't-fixture',
      appToken: APP_TOKEN,
      tableIds: { TABLE_SHOP_DAILY: 'tbl_shop' },
    }),
    /缺少 TABLE_SKC_INVENTORY/,
  );
  assert.equal(calls.length, 0);
});

test('surfaces API errors instead of silently continuing', async () => {
  const { fetchImpl } = fakeFetch({ failOnPost: 'tbl_shop' });
  await assert.rejects(
    createViews({
      fetchImpl,
      baseUrl: BASE_URL,
      token: 't-fixture',
      appToken: APP_TOKEN,
      tableIds: TABLE_IDS,
    }),
    /1254001 fixture failure/,
  );
});

test('every spec is a grid view and records its manual filter condition', () => {
  assert.equal(VIEW_SPECS.length, 4);
  for (const spec of VIEW_SPECS) {
    assert.equal(spec.viewType, 'grid');
    assert.ok(spec.filter.length > 0);
    assert.ok(spec.tableEnv.startsWith('TABLE_'));
  }
});
