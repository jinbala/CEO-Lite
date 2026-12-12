#!/usr/bin/env node
// H-01：应用由用户在飞书开发者后台创建；此脚本只在本地配置凭据（G-05）。
// 用法：node tools/setup/create-feishu-app.mjs --role A --env /path/to/.env
import fs from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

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

const USAGE = '用法：node tools/setup/create-feishu-app.mjs --role <A|B|C|S> --env <路径>\n';
const MANUAL =
  '请在飞书开发者后台手动创建或选用已有的企业自建应用并启用机器人；如租户策略要求，须由管理员审批。\n' +
  'A/B/C 的事件和回调应使用长连接，并在相应客户端在线时保存；S 无需订阅。\n' +
  '此命令仅保存本地凭据，不创建或验证应用，不调用飞书。App ID 和 App Secret 仅可在终端提示后输入。\n';

function roleRequirements(role) {
  const { name, desc, scopes, events, callbacks } = ROLE_SPECS[role];
  return `${role} ${name}：${desc}\n租户权限：${scopes.join(', ')}\n事件：${events.join(', ') || '无'}\n回调：${callbacks.join(', ') || '无'}\n`;
}

function readCredentials(input, output) {
  return new Promise((done) => {
    const silent = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    const terminal = createInterface({ input, output: silent, terminal: true, historySize: 0 });
    let appId;
    let acceptingInput = true;
    const onEnd = () => {
      // readline emits its partial line on EOF; do not treat it as a submission.
      acceptingInput = false;
    };
    input.prependOnceListener('end', onEnd);
    let result = { error: '输入已取消。' };
    terminal.once('close', () => {
      acceptingInput = false;
      input.removeListener('end', onEnd);
      output.write('\n');
      done(result);
    });
    terminal.on('error', () => {
      result = { error: '终端输入失败。' };
      terminal.close();
    });
    terminal.on('SIGINT', () => terminal.close());
    terminal.on('SIGTSTP', () => terminal.close());
    terminal.on('line', (line) => {
      if (!acceptingInput) return;
      if (!appId) {
        if (/^cli_[A-Za-z0-9]{1,128}$/.test(line)) {
          appId = line;
          output.write('\nApp Secret（隐藏输入）：');
          return;
        }
        result = { error: 'App ID 格式无效。' };
      } else if (/^[A-Za-z0-9_-]{1,256}$/.test(line)) {
        result = { appId, secret: line };
      } else {
        result = { error: 'App Secret 格式无效。' };
      }
      terminal.close();
    });
    if (input.isRaw) {
      output.write('App ID（隐藏输入）：');
    } else {
      result = { error: '无法启用隐藏输入。' };
      terminal.close();
    }
  });
}

async function withLock(lockPath, fn) {
  const deadline = Date.now() + 30000;
  let handle;
  while (handle === undefined) {
    try {
      handle = fs.openSync(lockPath, 'wx', 0o600);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) throw new Error('env lock timeout');
      await sleep(100);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      fs.closeSync(handle);
    } finally {
      fs.rmSync(lockPath, { force: true });
    }
  }
}

function readCurrentEnv(envPath) {
  let handle;
  try {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    handle = fs.openSync(envPath, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
  try {
    if (!fs.fstatSync(handle).isFile()) throw new Error('not a regular file');
    return fs.readFileSync(handle, 'utf8');
  } finally {
    fs.closeSync(handle);
  }
}

async function upsertEnv(envPath, pairs) {
  await withLock(`${envPath}.lock`, () => {
    const current = readCurrentEnv(envPath);
    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const seen = new Set();
    // Consume quoted multiline values without treating their contents as other assignments.
    const assignment =
      /^[\uFEFF \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*(?:=|:[ \t]+)[ \t]*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^\r\n]*)[^\r\n]*/gms;
    let next = current.replace(assignment, (line, key) => {
      if (!Object.hasOwn(pairs, key)) return line;
      seen.add(key);
      return `${line.startsWith('\uFEFF') ? '\uFEFF' : ''}${key}=${pairs[key]}`;
    });
    for (const [key, value] of Object.entries(pairs)) {
      if (seen.has(key)) continue;
      if (next && !next.endsWith('\n')) next += eol;
      next += `${key}=${value}${eol}`;
    }

    const tmpDir = fs.mkdtempSync(`${envPath}.tmp-`);
    try {
      const tmp = `${tmpDir}/credentials`;
      const handle = fs.openSync(tmp, 'wx', 0o600);
      try {
        fs.fchmodSync(handle, 0o600);
        fs.writeFileSync(handle, next, 'utf8');
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
      fs.renameSync(tmp, envPath);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}

export async function run(
  argv,
  {
    input = process.stdin,
    output = process.stdout,
    errors = process.stderr,
    platform = process.platform,
  } = {},
) {
  if (argv.length === 1 && argv[0] === '--help') {
    output.write(`${USAGE}${MANUAL}\n${Object.keys(ROLE_SPECS).map(roleRequirements).join('\n')}`);
    return 0;
  }
  let role;
  let envPath;
  try {
    const { values, tokens } = parseArgs({
      args: argv,
      options: { role: { type: 'string' }, env: { type: 'string' } },
      tokens: true,
    });
    if (tokens.length !== 2 || !Object.hasOwn(ROLE_SPECS, values.role) || !values.env?.trim()) {
      throw new Error('invalid options');
    }
    role = values.role;
    envPath = resolve(values.env);
  } catch {
    errors.write(USAGE);
    return 2;
  }
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') {
    errors.write('需要交互式终端；不接受管道或重定向输入/输出。\n');
    return 2;
  }
  if (platform === 'win32') {
    errors.write('请在 Linux/macOS 上运行；Windows 不提供此脚本要求的 POSIX 0600 权限。\n');
    return 2;
  }

  output.write(`${MANUAL}\n${roleRequirements(role)}\n`);
  let credentials;
  try {
    credentials = await readCredentials(input, output);
  } catch {
    errors.write('无法启用隐藏输入。\n');
    return 1;
  }
  if (credentials.error) {
    errors.write(`${credentials.error}\n`);
    return 1;
  }
  try {
    await upsertEnv(envPath, {
      [`FEISHU_APP_${role}_ID`]: credentials.appId,
      [`FEISHU_APP_${role}_SECRET`]: credentials.secret,
    });
  } catch {
    errors.write('无法保存凭据；请检查目标目录、文件权限和锁。\n');
    return 1;
  }
  output.write('CREDENTIALS_SAVED\n');
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await run(process.argv.slice(2));
}
