#!/usr/bin/env node
// 查看应用版本并按需提交发布（让事件订阅/回调配置在线上生效）。
// 用法：node publish-feishu-app.mjs <env-file> <role> [--publish]
import fs from 'node:fs';

const [envPath, role, flag] = process.argv.slice(2);
const env = {};
for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
const appId = env[`FEISHU_APP_${role}_ID`];
const appSecret = env[`FEISHU_APP_${role}_SECRET`];
const BASE = 'https://open.feishu.cn';

async function api(method, path, token, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const t = await api('POST', '/open-apis/auth/v3/tenant_access_token/internal', null, {
  app_id: appId,
  app_secret: appSecret,
});
const token = t.json.tenant_access_token;

const versions = await api(
  'GET',
  `/open-apis/application/v6/applications/${appId}/app_versions?lang=zh_cn&page_size=20`,
  token,
);
const items = versions.json?.data?.items ?? [];
console.log(`ROLE=${role} VERSIONS_CODE=${versions.json?.code} COUNT=${items.length}`);
for (const v of items) {
  console.log(
    `ROLE=${role} VERSION=${v.version} STATUS=${v.status} PUBLISH_STATUS=${v.publish_status ?? ''} CREATE_TIME=${v.create_time ?? ''}`,
  );
  if (v.version_id) {
    const detail = await api(
      'GET',
      `/open-apis/application/v6/applications/${appId}/app_versions/${v.version_id}?lang=zh_cn`,
      token,
    );
    const ver = detail.json?.data?.app_version ?? {};
    console.log(
      `ROLE=${role} DETAIL=${v.version} EVENTS=${(ver.events ?? []).join(',') || 'none'} PUBLISH_TIME=${ver.publish_time ?? ''} CODE=${detail.json?.code}`,
    );
  }
}

if (flag === '--publish') {
  const latest = items[0]?.version ?? '1.0.0';
  const parts = String(latest)
    .split('.')
    .map((n) => Number(n) || 0);
  while (parts.length < 3) parts.push(0);
  parts[2] += 1;
  const version = parts.join('.');
  const res = await api('POST', `/open-apis/application/v7/applications/${appId}/publish`, token, {
    mobile_default_ability: 'bot',
    pc_default_ability: 'bot',
    remark: 'CEO-Lite 初始化：配置事件与回调订阅方式',
    changelog: '配置长连接接收事件与卡片回调',
    version,
  });
  console.log(
    `ROLE=${role} PUBLISH_CODE=${res.json?.code} MSG=${(res.json?.msg ?? '').slice(0, 160)}`,
  );
  console.log(`ROLE=${role} PUBLISH_DATA=${JSON.stringify(res.json?.data ?? {})}`);
}
