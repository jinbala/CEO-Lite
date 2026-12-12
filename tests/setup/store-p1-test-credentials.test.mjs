import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { storeP1TestCredentials } from '../../tools/setup/store-p1-test-credentials.mjs';

const PREFIX = '/tmp/ceo-lite-p1-ws-';
const DIRECTORY = `${PREFIX}000001`;
const DESTINATION = `${DIRECTORY}/credentials.json`;
const UID = 1234;
const FIELDS = ['synthetic-t1-id', 'synthetic-t1-secret', 'synthetic-t2-id', 'synthetic-t2-secret'];

function fakeTty(lines = FIELDS.map((value) => `${value}\r`)) {
  const stdout = [];
  const stderr = [];
  const rawModes = [];
  const input = Object.assign(new PassThrough(), {
    fd: 0,
    isTTY: true,
    isRaw: false,
    setRawMode(raw) {
      rawModes.push(raw);
      this.isRaw = raw;
    },
  });
  let nextLine = 0;

  return {
    stdout,
    stderr,
    rawModes,
    options: {
      platform: 'linux',
      uid: UID,
      args: [],
      isTty: (fd) => [0, 1, 2].includes(fd),
      input,
      output: { fd: 1, isTTY: true, write: (text) => stdout.push(text) },
      prompt: {
        fd: 2,
        isTTY: true,
        write(text) {
          stderr.push(text);
          if (!text.endsWith(': ')) return;
          assert.ok(input.isRaw, 'echo must be disabled before each prompt');
          const line = lines[nextLine++];
          if (line !== undefined) queueMicrotask(() => input.write(Buffer.from(line)));
        },
      },
    },
  };
}

function fsError(code) {
  return Object.assign(new Error(code), { code });
}

function fakeFs() {
  const tmp = { isDirectory: () => true, uid: 0, mode: 0o1777 };
  const dirs = new Map();
  const files = new Map();
  let nextDir = 0;
  const fs = {
    lstatSync(path) {
      if (path === '/tmp') return tmp;
      if (dirs.has(path)) return dirs.get(path);
      if (!files.has(path)) throw fsError('ENOENT');
      return files.get(path);
    },
    mkdtempSync(prefix) {
      assert.equal(prefix, PREFIX);
      const path = `${prefix}${String(++nextDir).padStart(6, '0')}`;
      dirs.set(path, { isDirectory: () => true, uid: UID, mode: 0o500 });
      return path;
    },
    chmodSync(path, mode) {
      assert.ok(dirs.has(path), 'only change permissions inside the private directory');
      dirs.get(path).mode = mode;
    },
    rmdirSync(path) {
      assert.ok(dirs.has(path), 'only remove an importer-created directory');
      if ([...files.keys()].some((file) => file.startsWith(`${path}/`))) throw fsError('ENOTEMPTY');
      dirs.delete(path);
    },
    openSync(path, flags, mode) {
      assert.equal(flags, 'wx');
      assert.equal(mode, 0o600);
      const slash = path.lastIndexOf('/');
      assert.equal(dirs.get(path.slice(0, slash)).mode, 0o700);
      assert.match(path.slice(slash + 1), /^credentials\.json\..+\.tmp$/);
      if (files.has(path)) throw fsError('EEXIST');
      const file = { isFile: () => true, uid: UID, mode: 0o000, nlink: 1, ready: false };
      files.set(path, file);
      return file;
    },
    fchmodSync(file, mode) {
      file.mode = mode;
    },
    fstatSync(file) {
      return file;
    },
    writeFileSync(file, contents) {
      assert.equal(file.mode, 0o600);
      file.contents = contents;
    },
    fsyncSync(file) {
      file.ready = true;
    },
    closeSync(file) {
      file.closed = true;
    },
    linkSync(from, to) {
      if (files.has(to)) throw fsError('EEXIST');
      const file = files.get(from);
      assert.ok(file.ready && file.closed);
      file.nlink++;
      files.set(to, file);
    },
    unlinkSync(path) {
      const file = files.get(path);
      file.nlink--;
      files.delete(path);
    },
  };
  return { fs, files, dirs, tmp };
}

test('accepts a standard root-owned /tmp and hides all fields while publishing private JSON', async () => {
  const tty = fakeTty();
  const { fs, files, dirs, tmp } = fakeFs();
  await storeP1TestCredentials({ ...tty.options, fs });

  assert.deepEqual(tty.rawModes, [true, false]);
  assert.deepEqual(tty.stdout, [
    `STATUS=TEST_CREDENTIALS_SAVED\nUID=${UID}\nCREDENTIALS_PATH=${DESTINATION}\n`,
  ]);
  assert.equal(tty.stderr.join(''), 'T1 App ID: \nT1 App Secret: \nT2 App ID: \nT2 App Secret: \n');
  assert.equal(tmp.uid, 0);
  assert.equal(tmp.mode, 0o1777);
  assert.deepEqual([...dirs.keys()], [DIRECTORY]);
  assert.equal(dirs.get(DIRECTORY).mode, 0o700);
  assert.equal(dirs.get(DIRECTORY).uid, UID);
  assert.deepEqual([...files.keys()], [DESTINATION]);
  const file = files.get(DESTINATION);
  assert.equal(file.mode, 0o600);
  assert.equal(file.uid, UID);
  assert.equal(file.nlink, 1);
  assert.deepEqual(JSON.parse(file.contents), {
    T1: { appId: FIELDS[0], appSecret: FIELDS[1] },
    T2: { appId: FIELDS[2], appSecret: FIELDS[3] },
  });

  const second = fakeTty();
  await storeP1TestCredentials({ ...second.options, fs });
  const secondDestination = `${PREFIX}000002/credentials.json`;
  assert.deepEqual(second.stdout, [
    `STATUS=TEST_CREDENTIALS_SAVED\nUID=${UID}\nCREDENTIALS_PATH=${secondDestination}\n`,
  ]);
  assert.deepEqual([...files.keys()], [DESTINATION, secondDestination]);
  assert.equal(files.get(DESTINATION), file);
});

test('rejects duplicate IDs without writing a file', async () => {
  const tty = fakeTty([FIELDS[0], FIELDS[1], FIELDS[0], FIELDS[3]].map((value) => `${value}\r`));
  const { fs, files, dirs } = fakeFs();
  await assert.rejects(storeP1TestCredentials({ ...tty.options, fs }), {
    message: 'T1 and T2 App IDs must differ.',
  });
  assert.deepEqual(tty.rawModes, [true, false]);
  assert.deepEqual(tty.stdout, []);
  assert.equal(files.size, 0);
  assert.equal(dirs.size, 0);
});

test('rejects Windows, piped input, and arguments before prompting or writing', async () => {
  const tty = fakeTty();
  const { fs, files, dirs } = fakeFs();
  const options = { ...tty.options, fs };
  await assert.rejects(storeP1TestCredentials({ ...options, platform: 'win32' }), {
    message: 'Requires a POSIX environment.',
  });
  await assert.rejects(storeP1TestCredentials({ ...options, isTty: (fd) => fd !== 0 }), {
    message: 'Requires a real interactive POSIX TTY.',
  });
  await assert.rejects(storeP1TestCredentials({ ...options, args: [FIELDS[1]] }), {
    message: 'Command-line arguments are not accepted.',
  });
  assert.deepEqual(tty.rawModes, []);
  assert.deepEqual(tty.stderr, []);
  assert.deepEqual(tty.stdout, []);
  assert.equal(files.size, 0);
  assert.equal(dirs.size, 0);
});

test('does not modify an existing destination, including a dangling symlink', async () => {
  for (const symlink of [false, true]) {
    const tty = fakeTty();
    const { fs, files, dirs } = fakeFs();
    const existing = { isSymbolicLink: () => symlink, contents: 'pre-existing fixture' };
    files.set(DESTINATION, existing);
    await assert.rejects(storeP1TestCredentials({ ...tty.options, fs }), {
      message: 'Credential destination already exists.',
    });
    assert.deepEqual([...files], [[DESTINATION, existing]]);
    assert.ok(dirs.has(DIRECTORY));
    assert.equal(existing.contents, 'pre-existing fixture');
    assert.deepEqual(tty.rawModes, []);
  }
});

test('rejects /tmp without the sticky bit or a symlink /tmp without prompting', async () => {
  for (const parent of [
    { isDirectory: () => true, uid: 0, mode: 0o777 },
    { isDirectory: () => false, isSymbolicLink: () => true, uid: 0, mode: 0o1777 },
  ]) {
    const tty = fakeTty();
    const { fs, files, dirs } = fakeFs();
    const lstat = fs.lstatSync;
    fs.lstatSync = (path) => (path === '/tmp' ? parent : lstat(path));
    await assert.rejects(storeP1TestCredentials({ ...tty.options, fs }), {
      message: 'Requires a real /tmp directory with the sticky bit set.',
    });
    assert.deepEqual(tty.rawModes, []);
    assert.equal(files.size, 0);
    assert.equal(dirs.size, 0);
  }
});

test('preserves a competing file created just before publication and removes its own staging file', async () => {
  const tty = fakeTty();
  const { fs, files } = fakeFs();
  const existing = { contents: 'competing fixture' };
  const link = fs.linkSync;
  fs.linkSync = (from, to) => {
    files.set(DESTINATION, existing);
    link(from, to);
  };
  await assert.rejects(storeP1TestCredentials({ ...tty.options, fs }), {
    message: 'Credential destination already exists.',
  });
  assert.deepEqual([...files], [[DESTINATION, existing]]);
  assert.deepEqual(tty.stdout, []);
});

test('fails safely on directory setup or write errors without exposing sensitive messages', async () => {
  for (const operation of ['mkdtempSync', 'chmodSync', 'writeFileSync']) {
    const tty = fakeTty();
    const { fs, files, dirs } = fakeFs();
    fs[operation] = () => {
      throw new Error(FIELDS[1]);
    };
    await assert.rejects(storeP1TestCredentials({ ...tty.options, fs }), {
      message: 'Could not save test credentials.',
    });
    assert.equal(files.size, 0);
    assert.equal(dirs.size, 0);
    assert.deepEqual(tty.stdout, []);
    assert.ok(!tty.stderr.join('').includes(FIELDS[1]));
    if (operation !== 'writeFileSync') {
      assert.deepEqual(tty.rawModes, []);
      assert.deepEqual(tty.stderr, []);
    }
  }
});

test('restores TTY mode and writes nothing after Ctrl+C', async () => {
  const tty = fakeTty([`${FIELDS[0]}\r`, `${FIELDS[1]}\u0003`]);
  const { fs, files, dirs } = fakeFs();
  await assert.rejects(storeP1TestCredentials({ ...tty.options, fs }), {
    message: 'Credential input interrupted.',
  });
  assert.deepEqual(tty.rawModes, [true, false]);
  assert.equal(tty.stderr.join(''), 'T1 App ID: \nT1 App Secret: ');
  assert.deepEqual(tty.stdout, []);
  assert.equal(files.size, 0);
  assert.equal(dirs.size, 0);
});
