#!/usr/bin/env node
// 把应用的事件/回调订阅方式设为长连接，并打印完整返回。
import fs from 'node:fs';

const [envPath, role] = process.argv.slice(2);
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
const res = await api('PATCH', `/open-apis/application/v7/applications/${appId}/config`, token, {
  event: { subscription_type: 'websocket', add_events: ['im.message.receive_v1'] },
  callback: { callback_type: 'websocket', add_callbacks: ['card.action.trigger'] },
});
console.log(`ROLE=${role} HTTP=${res.status} BODY=${JSON.stringify(res.json)}`);
