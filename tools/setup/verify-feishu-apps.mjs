#!/usr/bin/env node
// 校验 4 个飞书自建应用：凭据、机器人能力、已生效权限、事件/回调订阅方式。
// 只读取服务器上的 .env，输出不含任何密钥。
import fs from 'node:fs';

const DESIRED = {
  A: {
    scopes: [
      'im:message',
      'im:message:send_as_bot',
      'im:message.p2p_msg:readonly',
      'im:resource',
      'bitable:app:readonly',
      'task:task:write',
      'task:task:read',
      'application:application:patch',
    ],
    events: ['im.message.receive_v1'],
    callbacks: ['card.action.trigger'],
  },
  B: {
    scopes: [
      'im:message',
      'im:message:send_as_bot',
      'im:message.p2p_msg:readonly',
      'task:task:write',
      'task:task:read',
      'bitable:app:readonly',
      'application:application:patch',
    ],
    events: ['im.message.receive_v1'],
    callbacks: ['card.action.trigger'],
  },
  C: {
    scopes: [
      'im:message',
      'im:message:send_as_bot',
      'im:message.p2p_msg:readonly',
      'docx:document:readonly',
      'wiki:wiki:readonly',
      'drive:drive:readonly',
      'application:application:patch',
    ],
    events: ['im.message.receive_v1'],
    callbacks: ['card.action.trigger'],
  },
  S: {
    scopes: [
      'im:message',
      'im:message:send_as_bot',
      'im:resource',
      'bitable:app',
      'application:application:patch',
    ],
    events: [],
    callbacks: [],
  },
};

const envPath = process.argv[2];
if (!envPath) {
  console.error('usage: verify-feishu-apps.mjs <env-file>');
  process.exit(2);
}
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

for (const [role, spec] of Object.entries(DESIRED)) {
  const appId = env[`FEISHU_APP_${role}_ID`];
  const appSecret = env[`FEISHU_APP_${role}_SECRET`];
  if (!appId || !appSecret) {
    console.log(`ROLE=${role} ERROR=missing_credentials`);
    continue;
  }
  const tokenRes = await api('POST', '/open-apis/auth/v3/tenant_access_token/internal', null, {
    app_id: appId,
    app_secret: appSecret,
  });
  const token = tokenRes.json?.tenant_access_token;
  console.log(
    `ROLE=${role} APP_ID=${appId} TOKEN=${token ? 'ok' : 'fail'} CODE=${tokenRes.json?.code ?? tokenRes.status}`,
  );
  if (!token) {
    console.log(`ROLE=${role} ERROR=${JSON.stringify(tokenRes.json).slice(0, 300)}`);
    continue;
  }

  const bot = await api('GET', '/open-apis/bot/v3/info', token);
  const botInfo = bot.json?.bot;
  console.log(
    `ROLE=${role} BOT=${botInfo ? `${botInfo.app_name}(activate=${botInfo.activate_status})` : 'n/a'} CODE=${bot.json?.code ?? bot.status}`,
  );

  const app = await api('GET', `/open-apis/application/v6/applications/${appId}?lang=zh_cn`, token);
  const info = app.json?.data?.app;
  const applied = (info?.app_scopes ?? []).map((s) => s.scope);
  console.log(
    `ROLE=${role} APP_INFO_CODE=${app.json?.code ?? app.status} STATUS=${info?.status ?? '?'} SCOPES=${applied.join(',') || 'n/a'}`,
  );

  const missing = spec.scopes.filter((s) => !applied.includes(s));
  console.log(`ROLE=${role} MISSING_SCOPES=${missing.join(',') || 'none'}`);

  if (spec.events.length || spec.callbacks.length) {
    const patch = await api(
      'PATCH',
      `/open-apis/application/v7/applications/${appId}/config`,
      token,
      {
        event: { subscription_type: 'websocket', add_events: spec.events },
        callback: { callback_type: 'websocket', add_callbacks: spec.callbacks },
      },
    );
    console.log(
      `ROLE=${role} PATCH_CODE=${patch.json?.code ?? patch.status} MSG=${(patch.json?.msg ?? '').slice(0, 120)}`,
    );
  }
}
