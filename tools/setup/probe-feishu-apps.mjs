#!/usr/bin/env node
// 只读探针：检查应用状态字段、事件/回调订阅方式，以及一个需要权限的只读接口是否可用。
import fs from 'node:fs';

const envPath = process.argv[2];
const env = {};
for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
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
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const roles = ['A', 'B', 'C', 'S'];
for (const role of roles) {
  const appId = env[`FEISHU_APP_${role}_ID`];
  const appSecret = env[`FEISHU_APP_${role}_SECRET`];
  const t = await api('POST', '/open-apis/auth/v3/tenant_access_token/internal', null, {
    app_id: appId,
    app_secret: appSecret,
  });
  const token = t.json.tenant_access_token;
  const app = await api('GET', `/open-apis/application/v6/applications/${appId}?lang=zh_cn`, token);
  const data = app.json?.data ?? {};
  const appObj = data.app ?? {};
  console.log(`ROLE=${role} APP_KEYS=${Object.keys(appObj).join(',')}`);
  const scopes = (appObj.scopes ?? []).map((s) => s.scope);
  console.log(`ROLE=${role} SCOPES=${scopes.join(',') || 'n/a'}`);
  console.log(`ROLE=${role} OWNER=${JSON.stringify(appObj.owner ?? null)}`);
  const cfg = await api('GET', `/open-apis/application/v7/applications/${appId}/config`, token);
  console.log(
    `ROLE=${role} CONFIG_CODE=${cfg.json?.code ?? cfg.status} EVENT_MODE=${cfg.json?.data?.event?.subscription_type ?? '?'} CALLBACK_MODE=${cfg.json?.data?.callback?.callback_type ?? '?'}`,
  );
  console.log(
    `ROLE=${role} EVENT=${JSON.stringify(appObj.event_subscription ?? null)} CALLBACK=${JSON.stringify(appObj.callback ?? null)}`,
  );
  if (role === 'A' || role === 'B') {
    const r = await api('GET', '/open-apis/task/v2/tasks?page_size=1', token);
    console.log(
      `ROLE=${role} TASK_PROBE_CODE=${r.json?.code} MSG=${(r.json?.msg ?? '').slice(0, 100)}`,
    );
  }
  if (role === 'C') {
    const r = await api('GET', '/open-apis/wiki/v2/spaces?page_size=1', token);
    console.log(
      `ROLE=${role} WIKI_PROBE_CODE=${r.json?.code} MSG=${(r.json?.msg ?? '').slice(0, 100)}`,
    );
  }
  if (role === 'S') {
    const r = await api('GET', '/open-apis/im/v1/chats?page_size=1', token);
    console.log(
      `ROLE=${role} CHAT_PROBE_CODE=${r.json?.code} MSG=${(r.json?.msg ?? '').slice(0, 100)}`,
    );
  }
}
