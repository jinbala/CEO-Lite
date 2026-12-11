#!/usr/bin/env node
// 一次性运维脚本（H-02）：在多维表格里建看板要用的四个视图（F2-21、F2-22）。
// 可重复执行：同名视图已存在就跳过，不重建、不覆盖用户手动调过的列宽。
//
// 筛选条件的落点（写在这里而不是 README：脚本是唯一事实来源）：
// 飞书开放平台的“视图”接口只保证 view_name / view_type，没有稳定的筛选条件写入接口。
// 因此脚本统一建 grid 视图，筛选条件按下面 FILTERS 在飞书界面里手动设置一次：
//   今日补货（F3）：SKC库存汇总，标记 包含 “断货/积压/可能起量/停止补货” 中任一，且 建议补货量 > 0
//                   —— 实际以 [F3] 补货提醒 每天写入的“今日补货”行/消息为准。
//   今天：按 日期 = 今天（店铺日汇总），用于“销量与订单趋势”当天的数据核对。
//   本周：按 日期 属于本周（周一至周日，北京时间）。
//   失败项：导入记录 T-08，结果 = 失败；同时覆盖活动日志里 结果 = 失败 的行。
// 若以后开放平台支持筛选条件写入，只需在 FILTERS 里补上 filter_info，脚本会自动带上。
// 用法：node tools/setup/create-bitable-views.mjs --env /path/to/.env [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BASE_URL = 'https://open.feishu.cn';
const DEFAULT_APP_TOKEN = '';

/**
 * 四个视图的规格。table 用 .env 里的 TABLE_* 键名，表 ID 在运行时读出。
 * filter 只是记录，用于界面里手动设置；接口不支持时脚本仍会建出 grid 视图。
 */
export const VIEW_SPECS = [
  {
    key: 'todayRestock',
    name: '今日补货',
    tableEnv: 'TABLE_SKC_INVENTORY',
    viewType: 'grid',
    filter: '根据 [F3] 补货提醒 当天写入的建议补货量 > 0 或存在断货/积压/可能起量/停止补货标记',
  },
  {
    key: 'today',
    name: '今天',
    tableEnv: 'TABLE_SHOP_DAILY',
    viewType: 'grid',
    filter: '日期 = 今天（北京时间）',
  },
  {
    key: 'thisWeek',
    name: '本周',
    tableEnv: 'TABLE_SHOP_DAILY',
    viewType: 'grid',
    filter: '日期 在本周一至本周日区间内（北京时间）',
  },
  {
    key: 'failures',
    name: '失败项',
    tableEnv: 'TABLE_IMPORT_LOG',
    viewType: 'grid',
    filter: '结果 = 失败（另需在活动日志表同样建一份）',
  },
];

function parseArgs(argv) {
  const out = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--env') out.env = argv[i + 1];
    else if (key === '--dry-run') out.dryRun = true;
    else if (key === '--base-url') out.baseUrl = argv[i + 1];
  }
  return out;
}

function readEnv(envPath) {
  const values = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    values[trimmed.slice(0, index)] = trimmed.slice(index + 1);
  }
  return values;
}

/** 统一请求：注入 fetch 便于测试；返回 data，非 0 的 code 抛错。 */
export async function request({ fetchImpl, baseUrl, method, apiPath, token, body }) {
  const response = await fetchImpl(`${baseUrl}${apiPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json; charset=utf-8',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json();
  if (payload.code !== 0) {
    throw new Error(`${method} ${apiPath} 失败：${payload.code} ${payload.msg ?? ''}`);
  }
  return payload.data ?? {};
}

/** 列出表里已有的视图名（分页）。 */
export async function listViewNames({ fetchImpl, baseUrl, token, appToken, tableId }) {
  const names = new Set();
  let pageToken = '';
  for (let page = 0; page < 100; page += 1) {
    const params = new URLSearchParams({ page_size: '100' });
    if (pageToken !== '') params.set('page_token', pageToken);
    const data = await request({
      fetchImpl,
      baseUrl,
      method: 'GET',
      apiPath: `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/views?${params.toString()}`,
      token,
    });
    for (const item of data.items ?? []) names.add(item.view_name);
    if (data.has_more !== true) return names;
    pageToken = data.page_token ?? '';
    if (pageToken === '') return names;
  }
  throw new Error(`分页超过 100 页：app=${appToken} table=${tableId}`);
}

/**
 * 建视图：已存在同名视图就跳过。返回 { created, skipped }。
 * fetchImpl 可注入（测试用），默认全局 fetch。
 */
export async function createViews({
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  token,
  appToken,
  tableIds,
  specs = VIEW_SPECS,
  log = () => {},
}) {
  const created = [];
  const skipped = [];
  const byTable = new Map();
  for (const spec of specs) {
    const tableId = (tableIds[spec.tableEnv] ?? '').trim();
    if (tableId === '') {
      throw new Error(`缺少 ${spec.tableEnv}：无法为视图“${spec.name}”定位表`);
    }
    const cacheKey = `${spec.tableEnv}:${tableId}`;
    let existing = byTable.get(cacheKey);
    if (existing === undefined) {
      existing = await listViewNames({ fetchImpl, baseUrl, token, appToken, tableId });
      byTable.set(cacheKey, existing);
    }
    if (existing.has(spec.name)) {
      skipped.push({ name: spec.name, tableId });
      log(`已有视图 ${spec.name} → ${tableId}`);
      continue;
    }
    const data = await request({
      fetchImpl,
      baseUrl,
      method: 'POST',
      apiPath: `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/views`,
      token,
      body: { view_name: spec.name, view_type: spec.viewType },
    });
    existing.add(spec.name);
    created.push({ name: spec.name, tableId, viewId: data.view?.view_id ?? data.view_id ?? null });
    log(`新建视图 ${spec.name}（${spec.viewType}）→ ${tableId}`);
  }
  return { created, skipped };
}

const invokedDirectly =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.env) {
    console.error('usage: node tools/setup/create-bitable-views.mjs --env <path> [--dry-run]');
    process.exit(2);
  }
  const env = readEnv(args.env);
  const appToken = (env['BITABLE_APP_TOKEN'] ?? '').trim() || DEFAULT_APP_TOKEN;
  if (appToken === '') {
    console.error('缺少 BITABLE_APP_TOKEN：先运行 create-bitable-tables.mjs');
    process.exit(2);
  }
  if (args.dryRun) {
    for (const spec of VIEW_SPECS) {
      console.log(`${spec.name}\t${spec.tableEnv}\t${spec.viewType}\t${spec.filter}`);
    }
    process.exit(0);
  }
  const appId = (env['FEISHU_APP_S_ID'] ?? '').trim();
  const appSecret = (env['FEISHU_APP_S_SECRET'] ?? '').trim();
  if (appId === '' || appSecret === '') {
    console.error('缺少 FEISHU_APP_S_ID / FEISHU_APP_S_SECRET');
    process.exit(2);
  }
  const baseUrl = args.baseUrl ?? DEFAULT_BASE_URL;
  const login = await (
    await fetch(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    })
  ).json();
  if (login.code !== 0) {
    console.error(`取令牌失败：${login.code} ${login.msg ?? ''}`);
    process.exit(1);
  }
  const result = await createViews({
    baseUrl,
    token: login.tenant_access_token,
    appToken,
    tableIds: env,
    log: (line) => console.log(line),
  });
  console.log(`完成：新建 ${result.created.length}，跳过 ${result.skipped.length}`);
}
