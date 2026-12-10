#!/usr/bin/env node
// 一次性运维脚本（H-02）：建多维表格文件和 11 张表（T-01~T-11），把表 ID 写回服务器 .env。
// 用系统应用（S）的 tenant_access_token 调飞书开放平台，可重复执行：已存在的表/字段不重建。
// 用法：node tools/setup/create-bitable-tables.mjs --env /path/to/.env [--owner ou_xxx] [--write-env]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SPEC = JSON.parse(fs.readFileSync(path.join(HERE, 'bitable-tables.json'), 'utf8'));
const BASE_URL = 'https://open.feishu.cn';
const DEFAULT_BASE_NAME = 'CEO-Lite 数据';

function parseArgs(argv) {
  const out = { writeEnv: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--env') out.env = argv[i + 1];
    else if (key === '--owner') out.owner = argv[i + 1];
    else if (key === '--name') out.name = argv[i + 1];
    else if (key === '--write-env') out.writeEnv = true;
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

function upsertEnv(envPath, pairs) {
  const current = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  let next = current;
  for (const [key, value] of Object.entries(pairs)) {
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^${key}=.*$`, 'm');
    next = pattern.test(next)
      ? next.replace(pattern, line)
      : `${next}${next === '' || next.endsWith('\n') ? '' : '\n'}${line}\n`;
  }
  const tmp = `${envPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, next, { mode: 0o600 });
  fs.renameSync(tmp, envPath);
}

async function feishu(method, apiPath, token, body) {
  const response = await fetch(`${BASE_URL}${apiPath}`, {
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

async function tenantToken(appId, appSecret) {
  const response = await fetch(`${BASE_URL}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });
  const payload = await response.json();
  if (payload.code !== 0) {
    throw new Error(`取令牌失败：${payload.code} ${payload.msg ?? ''}`);
  }
  return payload.tenant_access_token;
}

async function listAll(token, apiPath, key) {
  const items = [];
  let pageToken = '';
  for (let page = 0; page < 100; page += 1) {
    const params = new URLSearchParams({ page_size: '100' });
    if (pageToken !== '') params.set('page_token', pageToken);
    const data = await feishu('GET', `${apiPath}?${params.toString()}`, token);
    for (const item of data[key] ?? []) items.push(item);
    if (data.has_more !== true) return items;
    pageToken = data.page_token ?? '';
    if (pageToken === '') return items;
  }
  throw new Error(`分页超过 100 页：${apiPath}`);
}

const args = parseArgs(process.argv.slice(2));
if (!args.env) {
  console.error('usage: --env <path> [--owner ou_xxx] [--name 表格名] [--write-env]');
  process.exit(2);
}

const env = readEnv(args.env);
const appId = (env['FEISHU_APP_S_ID'] ?? '').trim();
const appSecret = (env['FEISHU_APP_S_SECRET'] ?? '').trim();
if (appId === '' || appSecret === '') {
  console.error('缺少 FEISHU_APP_S_ID / FEISHU_APP_S_SECRET');
  process.exit(2);
}

const token = await tenantToken(appId, appSecret);
const envPairs = {};

let appToken = (env['BITABLE_APP_TOKEN'] ?? '').trim();
if (appToken === '') {
  const created = await feishu('POST', '/open-apis/bitable/v1/apps', token, {
    name: args.name ?? DEFAULT_BASE_NAME,
  });
  appToken = created.app.app_token;
  envPairs['BITABLE_APP_TOKEN'] = appToken;
  console.log(`新建多维表格：${created.app.name} url=${created.app.url}`);
} else {
  console.log(`复用多维表格：${appToken}`);
}

if (args.owner !== undefined && args.owner !== '') {
  await feishu('POST', `/open-apis/drive/v1/permissions/${appToken}/members?type=bitable`, token, {
    member_type: 'openid',
    member_id: args.owner,
    perm: 'full_access',
  });
  console.log(`已把 ${args.owner} 加为可管理协作者`);
}

const existing = await listAll(token, `/open-apis/bitable/v1/apps/${appToken}/tables`, 'items');
const tableIdByName = new Map(existing.map((table) => [table.name, table.table_id]));

for (const spec of SPEC.tables) {
  const tableId = tableIdByName.get(spec.name);
  if (tableId === undefined) {
    const data = await feishu('POST', `/open-apis/bitable/v1/apps/${appToken}/tables`, token, {
      table: {
        name: spec.name,
        fields: spec.fields.map((field) => ({ field_name: field.name, type: field.type })),
      },
    });
    console.log(`新建表 ${spec.name}（${spec.fields.length} 列）→ ${data.table_id}`);
    envPairs[spec.env] = data.table_id;
    continue;
  }
  const fields = await listAll(
    token,
    `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/fields`,
    'items',
  );
  const have = new Set(fields.map((field) => field.field_name));
  for (const field of spec.fields) {
    if (have.has(field.name)) continue;
    await feishu('POST', `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/fields`, token, {
      field_name: field.name,
      type: field.type,
    });
    console.log(`  补字段 ${spec.name}.${field.name}（type=${field.type}）`);
  }
  console.log(`已有表 ${spec.name} → ${tableId}`);
  envPairs[spec.env] = tableId;
}

for (const [key, value] of Object.entries(envPairs)) {
  console.log(`${key}=${value}`);
}

// 用接口新建多维表格时会带一张默认表（飞书命名“数据表”），规格里没有就删掉。
const specNames = new Set(SPEC.tables.map((spec) => spec.name));
for (const table of existing) {
  if (specNames.has(table.name) || table.name !== '数据表') continue;
  await feishu('DELETE', `/open-apis/bitable/v1/apps/${appToken}/tables/${table.table_id}`, token);
  console.log(`删除默认表 数据表 → ${table.table_id}`);
}

if (args.writeEnv) {
  upsertEnv(args.env, envPairs);
  console.log(`已写回 ${args.env}`);
}
