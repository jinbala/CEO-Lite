/** 用 yauzl 逐条打开 ZIP，一次只读一个分片，读完即释放（F2-16、EP-F2-05）。 */
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';

export interface ZipPart {
  name: string;
  buffer: Buffer;
}

/** 分片按文件名排序，part-2 必须排在 part-10 前面。 */
export function comparePartNames(left: string, right: string): number {
  const locale = left.localeCompare(right, 'zh-CN', { numeric: true, sensitivity: 'base' });
  if (locale !== 0) {
    return locale;
  }
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

export async function* openZipParts(zipPath: string): AsyncGenerator<ZipPart> {
  const names = await listPartNames(zipPath);
  if (names.length === 0) {
    return;
  }
  const zipFile = await openZip(zipPath);
  try {
    const pending = new Map<string, yauzl.Entry>();
    let nextIndex = 0;
    for await (const entry of iterateEntries(zipFile)) {
      if (!isSpreadsheetEntry(entry.fileName)) {
        continue;
      }
      pending.set(entry.fileName, entry);
      while (nextIndex < names.length) {
        const wanted = names[nextIndex];
        if (wanted === undefined) {
          break;
        }
        const found = pending.get(wanted);
        if (found === undefined) {
          break;
        }
        pending.delete(wanted);
        nextIndex += 1;
        yield { name: wanted, buffer: await readEntry(zipFile, found) };
      }
    }
  } finally {
    zipFile.close();
  }
}

/** 先只读中央目录里的文件名并排序，再按顺序逐个解压（分片顺序与文件到达顺序无关）。 */
export async function listPartNames(zipPath: string): Promise<string[]> {
  const zipFile = await openZip(zipPath);
  const names: string[] = [];
  try {
    for await (const entry of iterateEntries(zipFile)) {
      if (isSpreadsheetEntry(entry.fileName)) {
        names.push(entry.fileName);
      }
    }
  } finally {
    zipFile.close();
  }
  return names.sort(comparePartNames);
}

/** 只收 .xlsx；跳过目录、macOS 元数据和 Office 临时文件。 */
function isSpreadsheetEntry(fileName: string): boolean {
  const normalized = fileName.replace(/\\/g, '/');
  if (normalized.endsWith('/') || normalized.startsWith('__MACOSX/')) {
    return false;
  }
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  if (base.startsWith('~$')) {
    return false;
  }
  return /\.xlsx$/i.test(base);
}

function openZip(zipPath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: false }, (error, zipFile) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(zipFile);
    });
  });
}

/** 懒读取：每处理完一条再要下一条，避免一次解压全部条目。 */
async function* iterateEntries(zipFile: yauzl.ZipFile): AsyncGenerator<yauzl.Entry> {
  const queue: yauzl.Entry[] = [];
  let ended = false;
  let failure: Error | null = null;
  let wake: (() => void) | null = null;
  const notify = (): void => {
    const resume = wake;
    wake = null;
    resume?.();
  };
  zipFile.on('entry', (entry: yauzl.Entry) => {
    queue.push(entry);
    notify();
  });
  zipFile.on('end', () => {
    ended = true;
    notify();
  });
  zipFile.on('error', (error: Error) => {
    failure = error;
    ended = true;
    notify();
  });
  zipFile.readEntry();
  while (!ended || queue.length > 0) {
    if (failure !== null) {
      throw failure;
    }
    const entry = queue.shift();
    if (entry === undefined) {
      await new Promise<void>((resolve) => {
        wake = resolve;
        if (queue.length > 0 || ended) {
          notify();
        }
      });
      continue;
    }
    yield entry;
    zipFile.readEntry();
  }
  if (failure !== null) {
    throw failure;
  }
}

function readEntry(zipFile: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (error, stream) => {
      if (error) {
        reject(error);
        return;
      }
      collectStream(stream).then(resolve, reject);
    });
  });
}

function collectStream(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let ended = false;

    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.once('error', reject);
    stream.once('end', () => {
      ended = true;
      resolve(Buffer.concat(chunks));
    });
    stream.once('close', () => {
      if (!ended) {
        reject(new Error('zip_stream_closed_before_end'));
      }
    });
  });
}
