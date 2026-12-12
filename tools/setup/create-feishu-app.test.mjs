import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { run } from './create-feishu-app.mjs';

const cli = fileURLToPath(new URL('./create-feishu-app.mjs', import.meta.url));
const roles = ['A', 'B', 'C', 'S'];
const idKey = (role) => `FEISHU_APP_${role}_ID`;
const secretKey = (role) => `FEISHU_APP_${role}_SECRET`;
const fixtureSecret = () => randomBytes(16).toString('hex');

function sandbox(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'feishu-setup-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Never use a real .env path, even for disposable fixtures.
  return { dir, target: join(dir, 'fixture.conf') };
}

function terminal({ rawAvailable = true, platform = 'linux' } = {}) {
  const input = new PassThrough();
  const rawModes = [];
  input.isTTY = true;
  input.setRawMode = (enabled) => {
    rawModes.push(enabled);
    input.isRaw = enabled && rawAvailable;
    return input;
  };
  const capture = () => {
    let text = '';
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        text += chunk.toString();
        callback();
      },
    });
    stream.isTTY = true;
    return { stream, read: () => text };
  };
  const out = capture();
  const err = capture();
  return { input, rawModes, output: out.stream, errors: err.stream, platform, out, err };
}

function assertHidden(transcript, ...values) {
  for (const value of values) {
    // Compare booleans so assertions cannot dump credentials or a leaking transcript.
    assert.ok(!transcript.includes(value), 'credential must not appear in terminal output');
  }
}

function credentials(tty, appId, secret) {
  tty.input.write(`${appId}\r`);
  tty.input.write(`${secret}\r`);
}

test('help works without a TTY and lists manual creation and all role requirements', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, '--help'], {
    encoding: 'utf8',
    env: {},
  });
  assert.equal(status, 0);
  assert.equal(stderr === '', true);
  assert.match(stdout, /开发者后台手动.*管理员审批/);
  assert.match(stdout, /A 运营助理[\s\S]*im:resource[\s\S]*B 秘书助理[\s\S]*task:task:read/);
  assert.match(stdout, /C 资料助理[\s\S]*wiki:wiki:readonly[\s\S]*S 系统助手/);
  assert.equal(stdout.split('事件：im.message.receive_v1\n回调：card.action.trigger').length, 4);
  assert.match(stdout, /S 系统助手[\s\S]*bitable:app, [^\n]+\n事件：无\n回调：无/);
});

test('refuses noninteractive stdin and does not echo input or create the target', (t) => {
  const { dir, target } = sandbox(t);
  const secret = fixtureSecret();
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [cli, '--role', 'A', '--env', target],
    { input: `cli_fixture\n${secret}\n`, encoding: 'utf8', env: {} },
  );
  assertHidden(`${stdout}${stderr}`, secret);
  assert.equal(status, 2);
  assert.ok(stderr?.includes('需要交互式终端'));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('rejects unknown options, extra values, duplicate options and invalid roles without echoing', async (t) => {
  const { dir, target } = sandbox(t);
  const secret = fixtureSecret();
  const base = ['--role', 'A', '--env', target];
  for (const args of [
    [...base, '--secret', secret],
    [...base, secret],
    [...base, '--role', 'S'],
    ['--role', 'toString', '--env', target],
    ['--role', 'A', '--env'],
  ]) {
    const tty = terminal();
    assert.equal(await run(args, tty), 2);
    assertHidden(tty.out.read() + tty.err.read(), secret);
    assert.deepEqual(tty.rawModes, []);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('refuses to prompt if no hidden input or no POSIX permissions are available', async (t) => {
  const { dir, target } = sandbox(t);
  const args = ['--role', 'A', '--env', target];
  const noRaw = terminal({ rawAvailable: false });
  assert.equal(await run(args, noRaw), 1);
  assert.ok(!noRaw.out.read().includes('App ID（隐藏输入）'));
  assert.deepEqual(noRaw.rawModes, [true, false]);
  const windows = terminal({ platform: 'win32' });
  assert.equal(await run(args, windows), 2);
  assert.deepEqual(windows.rawModes, []);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('updates each role, preserves other content and replaces the file with private permissions', async (t) => {
  const { dir, target } = sandbox(t);
  const originalSecret = fixtureSecret();
  const unmanaged =
    '# fixture\r\nUNRELATED=keep\r\nMULTILINE="first\r\nFEISHU_APP_A_ID=last"\r\n' +
    'BACKTICK=`first\r\nFEISHU_APP_A_ID=last`\r\n';
  fs.writeFileSync(
    target,
    `${unmanaged}export ${idKey('A')} = cli_previous\r\n${secretKey('A')}=${originalSecret}\r\n${secretKey('A')}=${originalSecret}`,
    { mode: 0o644 },
  );
  const supplied = new Map();
  for (const role of roles) {
    const appId = `cli_fixture${role}`;
    const secret = fixtureSecret();
    supplied.set(role, { appId, secret });
    const tty = terminal();
    const pending = run(['--role', role, '--env', target], tty);
    assert.deepEqual(tty.rawModes, [true]);
    credentials(tty, appId, secret);
    assert.equal(await pending, 0);
    assertHidden(tty.out.read() + tty.err.read(), appId, secret, originalSecret);
    assert.ok(tty.out.read().includes('CREDENTIALS_SAVED'));
    assert.equal(tty.err.read() === '', true);
    assert.deepEqual(tty.rawModes, [true, false]);
  }
  const saved = fs.readFileSync(target, 'utf8');
  assert.ok(saved.startsWith(unmanaged), 'must preserve unrelated assignments and line endings');
  assert.ok(!saved.includes(originalSecret), 'no stale copy of the replaced secret may remain');
  const parsed = parseEnv(saved);
  for (const [role, { appId, secret }] of supplied) {
    assert.ok(parsed[idKey(role)] === appId, 'expected role ID to be saved');
    assert.ok(parsed[secretKey(role)] === secret, 'expected role secret to be saved');
  }
  if (process.platform !== 'win32') assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ['fixture.conf']);
});

test('creates a missing target only after both credentials are submitted', async (t) => {
  const { dir, target } = sandbox(t);
  const secret = fixtureSecret();
  const tty = terminal();
  const pending = run(['--role', 'C', '--env', target], tty);
  tty.input.write('cli_fixtureC\r');
  assert.deepEqual(fs.readdirSync(dir), []);
  tty.input.write(`${secret}\r`);
  assert.equal(await pending, 0);
  assertHidden(tty.out.read() + tty.err.read(), secret);
  const saved = parseEnv(fs.readFileSync(target, 'utf8'));
  assert.ok(saved[secretKey('C')] === secret);
  if (process.platform !== 'win32') assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ['fixture.conf']);
});

test('Ctrl+C, EOF and invalid input leave the target untouched without leaking input', async (t) => {
  const { dir, target } = sandbox(t);
  const secret = fixtureSecret();
  const oldSecret = fixtureSecret();
  const previous = `${secretKey('A')}=${oldSecret}\n`;
  fs.writeFileSync(target, previous, { mode: 0o600 });
  for (const cancel of [
    (input) => input.write(`${secret}\u0003`),
    (input) => input.end(secret),
    (input) => input.write(`${secret}=invalid\r`),
  ]) {
    const tty = terminal();
    const pending = run(['--role', 'A', '--env', target], tty);
    tty.input.write('cli_fixture\r');
    cancel(tty.input);
    assert.equal(await pending, 1);
    assertHidden(tty.out.read() + tty.err.read(), secret, oldSecret);
    assert.deepEqual(tty.rawModes, [true, false]);
    assert.ok(fs.readFileSync(target, 'utf8') === previous, 'cancelled input must not save');
  }
  assert.deepEqual(fs.readdirSync(dir), ['fixture.conf']);
});

test('waits for the existing file lock before merging a different role', async (t) => {
  const { dir, target } = sandbox(t);
  const tty = terminal();
  const secret = fixtureSecret();
  const preserved = fixtureSecret();
  const lock = `${target}.lock`;
  fs.writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
  const pending = run(['--role', 'B', '--env', target], tty);
  credentials(tty, 'cli_fixtureB', secret);
  await setImmediate();
  assert.deepEqual(fs.readdirSync(dir), ['fixture.conf.lock']);
  fs.writeFileSync(target, `${secretKey('S')}=${preserved}\n`, { mode: 0o600 });
  fs.rmSync(lock);
  assert.equal(await pending, 0);
  assertHidden(tty.out.read() + tty.err.read(), secret, preserved);
  const parsed = parseEnv(fs.readFileSync(target, 'utf8'));
  assert.ok(parsed[secretKey('B')] === secret && parsed[secretKey('S')] === preserved);
  assert.deepEqual(fs.readdirSync(dir), ['fixture.conf']);
});

test('a failed atomic rename keeps the old file, cleans up and redacts errors', async (t) => {
  const { dir, target } = sandbox(t);
  const secret = fixtureSecret();
  const oldSecret = fixtureSecret();
  const previous = `${secretKey('S')}=${oldSecret}\n`;
  fs.writeFileSync(target, previous, { mode: 0o600 });
  const rename = t.mock.method(fs, 'renameSync', () => {
    throw new Error(`simulated write failure: ${secret}`);
  });
  const tty = terminal();
  const pending = run(['--role', 'S', '--env', target], tty);
  credentials(tty, 'cli_fixtureS', secret);
  assert.equal(await pending, 1);
  assertHidden(tty.out.read() + tty.err.read(), secret, oldSecret);
  assert.equal(rename.mock.callCount(), 1);
  assert.ok(!tty.out.read().includes('CREDENTIALS_SAVED'));
  assert.ok(
    fs.readFileSync(target, 'utf8') === previous,
    'failed rename must leave old data intact',
  );
  assert.deepEqual(fs.readdirSync(dir), ['fixture.conf']);
});
