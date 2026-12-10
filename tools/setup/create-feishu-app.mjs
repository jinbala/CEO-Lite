#!/usr/bin/env node
// 一次性运维脚本（H-01）：用飞书官方 SDK 的 registerApp 设备授权流程创建自建应用，
// 凭据直接写入服务器上的 .env（G-05：密钥只放服务器环境文件，不经过聊天和 Git）。
// 用法：node tools/setup/create-feishu-app.mjs --role A --env /path/to/.env
import fs from 'node:fs';
import { registerApp } from '@larksuiteoapi/node-sdk';

const ROLE_SPECS = {
  A: {
    name: '运营助理',
    desc: 'CEO-Lite 运营助理：查经营数据、给补货建议、创建任务',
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
    name: '秘书助理',
    desc: 'CEO-Lite 秘书助理：管理任务、汇总活动记录、写周报',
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
    name: '资料助理',
    desc: 'CEO-Lite 资料助理：基于知识库和文档回答问题并给出出处',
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
    name: '系统助手',
    desc: 'CEO-Lite 系统应用：定时推送、导入结果和告警，不接收对话',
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

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--role') out.role = argv[i + 1];
    else if (key === '--env') out.env = argv[i + 1];
  }
  return out;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withLock(lockPath, fn) {
  const deadline = Date.now() + 30000;
  let handle;
  while (!handle) {
    try {
      handle = fs.openSync(lockPath, 'wx');
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() > deadline) throw new Error(`env lock timeout: ${lockPath}`);
      await sleep(100);
    }
  }
  try {
    return await fn();
  } finally {
    fs.closeSync(handle);
    fs.rmSync(lockPath, { force: true });
  }
}

async function upsertEnv(envPath, pairs) {
  await withLock(`${envPath}.lock`, () => {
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
  });
}

const args = parseArgs(process.argv.slice(2));
const spec = ROLE_SPECS[args.role];
if (!spec) {
  console.error('usage: --role <A|B|C|S> --env <path>');
  process.exit(2);
}
if (!args.env) {
  console.error('missing --env');
  process.exit(2);
}

console.log(`ROLE=${args.role} NAME=${spec.name}`);
console.log('请用飞书打开下面的链接完成授权（10 分钟内有效）：');

const result = await registerApp({
  createOnly: true,
  source: 'ceo-lite-setup',
  appPreset: { name: spec.name, desc: spec.desc },
  addons: {
    scopes: { tenant: spec.scopes },
    events: { items: { tenant: spec.events } },
    callbacks: { items: spec.callbacks },
  },
  onQRCodeReady: ({ url, expireIn }) => {
    console.log(`AUTH_URL=${url}`);
    console.log(`EXPIRES_IN=${expireIn}`);
  },
  onStatusChange: (info) => {
    console.log(`STATUS=${info.status}`);
  },
});

await upsertEnv(args.env, {
  [`FEISHU_APP_${args.role}_ID`]: result.client_id,
  [`FEISHU_APP_${args.role}_SECRET`]: result.client_secret,
});
console.log(`APP_ID=${result.client_id}`);
console.log('CREDENTIALS_SAVED');
