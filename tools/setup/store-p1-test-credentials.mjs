import { randomUUID } from 'node:crypto';
import * as nativeFs from 'node:fs';
import { isatty } from 'node:tty';
import { pathToFileURL } from 'node:url';

const PROMPTS = ['T1 App ID: ', 'T1 App Secret: ', 'T2 App ID: ', 'T2 App Secret: '];
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const MODE_MASK = 0o7777;
const MAX_FIELD_LENGTH = 1024;

class CredentialError extends Error {}

async function readHiddenFields(input, prompt) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const wasRaw = input.isRaw;
  const fields = [];
  let line = '';
  let finished = false;
  const fail = (message) => {
    finished = true;
    reject(new CredentialError(message));
  };
  const abort = () => fail('Credential input interrupted.');
  const onData = (bytes) => {
    if (finished) return;
    try {
      for (let i = 0; i < bytes.length; i++) {
        const byte = bytes[i];
        if (byte === 3 || byte === 4) return abort();
        if (byte === 8 || byte === 127) {
          line = line.slice(0, -1);
          continue;
        }
        if (byte === 13 || byte === 10) {
          const end = i + (byte === 13 && bytes[i + 1] === 10 ? 2 : 1);
          if (!line || end !== bytes.length) return fail('Invalid credential input.');
          fields.push(line);
          line = '';
          prompt.write('\n');
          if (fields.length === PROMPTS.length) {
            finished = true;
            resolve(fields);
          } else {
            prompt.write(PROMPTS[fields.length]);
          }
          return;
        }
        if (byte < 33 || byte > 126 || line.length === MAX_FIELD_LENGTH) {
          return fail('Invalid credential input.');
        }
        line += String.fromCharCode(byte);
      }
    } catch {
      abort();
    }
  };

  try {
    for (const signal of SIGNALS) process.on(signal, abort);
    input.on('end', abort);
    input.on('error', abort);
    input.on('close', abort);
    input.setRawMode(true);
    prompt.write(PROMPTS[0]);
    input.on('data', onData);
    return await promise;
  } finally {
    input.pause();
    input.off('data', onData);
    input.off('end', abort);
    input.off('error', abort);
    input.off('close', abort);
    for (const signal of SIGNALS) process.off(signal, abort);
    input.setRawMode(wasRaw);
  }
}

function assertStickyTmp(fs) {
  const tmp = fs.lstatSync('/tmp');
  if (!tmp.isDirectory() || (tmp.mode & 0o1000) === 0) {
    throw new CredentialError('Requires a real /tmp directory with the sticky bit set.');
  }
}

function assertPrivateDirectory(fs, directory, uid) {
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & MODE_MASK) !== DIRECTORY_MODE) {
    throw new CredentialError('Could not establish private credential directory permissions.');
  }
}

function assertDestinationAvailable(fs, destination) {
  try {
    fs.lstatSync(destination);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  throw new CredentialError('Credential destination already exists.');
}

function publishCredentials(fs, uid, destination, contents) {
  const staging = `${destination}.${randomUUID()}.tmp`;
  const fd = fs.openSync(staging, 'wx', FILE_MODE);
  try {
    try {
      fs.fchmodSync(fd, FILE_MODE);
      const info = fs.fstatSync(fd);
      if (
        !info.isFile() ||
        info.uid !== uid ||
        (info.mode & MODE_MASK) !== FILE_MODE ||
        info.nlink !== 1
      ) {
        throw new CredentialError('Could not establish private credential file permissions.');
      }
      fs.writeFileSync(fd, contents, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    try {
      fs.linkSync(staging, destination);
    } catch (error) {
      if (error?.code === 'EEXIST')
        throw new CredentialError('Credential destination already exists.');
      throw error;
    }
  } finally {
    fs.unlinkSync(staging);
  }
}

export async function storeP1TestCredentials({
  platform = process.platform,
  uid = process.getuid?.(),
  args = process.argv.slice(2),
  input = process.stdin,
  output = process.stdout,
  prompt = process.stderr,
  isTty = isatty,
  fs = nativeFs,
} = {}) {
  let directory;
  try {
    if (platform === 'win32' || !Number.isInteger(uid)) {
      throw new CredentialError('Requires a POSIX environment.');
    }
    if (args.length !== 0) throw new CredentialError('Command-line arguments are not accepted.');
    if (
      ![input, output, prompt].every((stream) => stream.isTTY === true && isTty(stream.fd)) ||
      typeof input.setRawMode !== 'function'
    ) {
      throw new CredentialError('Requires a real interactive POSIX TTY.');
    }

    assertStickyTmp(fs);
    directory = fs.mkdtempSync('/tmp/ceo-lite-p1-ws-');
    const created = fs.lstatSync(directory);
    if (!created.isDirectory() || created.uid !== uid) {
      throw new CredentialError('Could not establish private credential directory permissions.');
    }
    fs.chmodSync(directory, DIRECTORY_MODE);
    assertPrivateDirectory(fs, directory, uid);
    const destination = `${directory}/credentials.json`;
    assertDestinationAvailable(fs, destination);
    const [t1Id, t1Secret, t2Id, t2Secret] = await readHiddenFields(input, prompt);
    if (t1Id === t2Id) throw new CredentialError('T1 and T2 App IDs must differ.');

    assertStickyTmp(fs);
    assertPrivateDirectory(fs, directory, uid);
    assertDestinationAvailable(fs, destination);
    const contents = JSON.stringify({
      T1: { appId: t1Id, appSecret: t1Secret },
      T2: { appId: t2Id, appSecret: t2Secret },
    });
    publishCredentials(fs, uid, destination, contents);
    output.write(`STATUS=TEST_CREDENTIALS_SAVED\nUID=${uid}\nCREDENTIALS_PATH=${destination}\n`);
  } catch (error) {
    if (directory !== undefined) {
      try {
        fs.rmdirSync(directory);
      } catch (cleanupError) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(cleanupError?.code)) {
          throw new CredentialError('Could not clean up the private credential directory.');
        }
      }
    }
    if (error instanceof CredentialError) throw error;
    throw new CredentialError('Could not save test credentials.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await storeP1TestCredentials();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
