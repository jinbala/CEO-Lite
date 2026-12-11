import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256Hex } from '../logger.js';

/** 状态条目：值任意可 JSON 序列化，带过期时间（X-11）。 */
export interface StateEntry<T = unknown> {
  value: T;
  expiresAt: number | null;
  updatedAt: number;
}

export interface KvStore {
  get<T>(key: string): Promise<StateEntry<T> | null>;
  put<T>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<boolean>;
  /** 原子比较并交换：当前值等于 expected 时才写入 next；返回是否成功（F6-13a）。 */
  compareAndSwap<T>(key: string, expected: T, next: T, ttlSeconds?: number): Promise<boolean>;
  /** 只在 key 不存在时写入；返回是否真的写入了（事件去重，F6-05）。 */
  putIfAbsent<T>(key: string, value: T, ttlSeconds?: number): Promise<boolean>;
  /** 按 key 前缀列出未过期条目（确认过期扫描，M-07）。 */
  list<T>(prefix: string): Promise<Array<{ key: string; value: T; expiresAt: number | null }>>;
  sweep(): Promise<number>;
}

export interface FileKvStoreOptions {
  /** 数据卷目录；不存在会自动创建。 */
  directory: string;
  /** 当前时间来源，测试可注入。 */
  now?: () => number;
}

function safeFileName(key: string): string {
  return `${sha256Hex(key)}.json`;
}

/**
 * 文件状态存储：一条一个文件，写临时文件后 rename，重启不丢（X-11、F6-05、F7-10）。
 * 同一进程内用 promise 链串行化同一 key 的写操作，保证 compareAndSwap 的原子性。
 */
export class FileKvStore implements KvStore {
  private readonly directory: string;
  private readonly now: () => number;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(options: FileKvStoreOptions) {
    this.directory = options.directory;
    this.now = options.now ?? (() => Date.now());
  }

  private filePath(key: string): string {
    return path.join(this.directory, safeFileName(key));
  }

  private async ensureDirectory(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
  }

  private async withLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.then(operation, operation);
    const guard = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(key, guard);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === guard) {
        this.locks.delete(key);
      }
    }
  }

  private async readEntry<T>(key: string): Promise<StateEntry<T> | null> {
    try {
      const text = await readFile(this.filePath(key), 'utf8');
      const parsed = JSON.parse(text) as {
        key: string;
        value: T;
        expiresAt: number | null;
        updatedAt: number;
      };
      if (parsed.expiresAt !== null && parsed.expiresAt <= this.now()) {
        await rm(this.filePath(key), { force: true });
        return null;
      }
      return { value: parsed.value, expiresAt: parsed.expiresAt, updatedAt: parsed.updatedAt };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  private async writeEntry<T>(key: string, value: T, ttlSeconds?: number): Promise<StateEntry<T>> {
    await this.ensureDirectory();
    const now = this.now();
    const entry: StateEntry<T> = {
      value,
      expiresAt: typeof ttlSeconds === 'number' ? now + ttlSeconds * 1000 : null,
      updatedAt: now,
    };
    const target = this.filePath(key);
    const temporary = `${target}.${process.pid}.${now}.tmp`;
    await writeFile(temporary, JSON.stringify({ key, ...entry }), 'utf8');
    await rename(temporary, target);
    return entry;
  }

  async get<T>(key: string): Promise<StateEntry<T> | null> {
    return this.readEntry<T>(key);
  }

  async put<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    await this.withLock(key, async () => {
      await this.writeEntry(key, value, ttlSeconds);
    });
  }

  async delete(key: string): Promise<boolean> {
    return this.withLock(key, async () => {
      const existing = await this.readEntry(key);
      if (existing === null) {
        return false;
      }
      await rm(this.filePath(key), { force: true });
      return true;
    });
  }

  async compareAndSwap<T>(
    key: string,
    expected: T,
    next: T,
    ttlSeconds?: number,
  ): Promise<boolean> {
    return this.withLock(key, async () => {
      const existing = await this.readEntry<T>(key);
      if (existing === null) {
        return false;
      }
      if (JSON.stringify(existing.value) !== JSON.stringify(expected)) {
        return false;
      }
      await this.writeEntry(key, next, ttlSeconds);
      return true;
    });
  }

  async putIfAbsent<T>(key: string, value: T, ttlSeconds?: number): Promise<boolean> {
    return this.withLock(key, async () => {
      const existing = await this.readEntry<T>(key);
      if (existing !== null) {
        return false;
      }
      await this.writeEntry(key, value, ttlSeconds);
      return true;
    });
  }

  async list<T>(
    prefix: string,
  ): Promise<Array<{ key: string; value: T; expiresAt: number | null }>> {
    await this.ensureDirectory();
    const entries = await import('node:fs/promises').then((fs) => fs.readdir(this.directory));
    const out: Array<{ key: string; value: T; expiresAt: number | null }> = [];
    for (const entry of entries) {
      if (!entry.endsWith('.json')) {
        continue;
      }
      try {
        const text = await readFile(path.join(this.directory, entry), 'utf8');
        const parsed = JSON.parse(text) as {
          key?: string;
          value: T;
          expiresAt: number | null;
        };
        if (typeof parsed.key !== 'string' || !parsed.key.startsWith(prefix)) {
          continue;
        }
        if (parsed.expiresAt !== null && parsed.expiresAt <= this.now()) {
          continue;
        }
        out.push({ key: parsed.key, value: parsed.value, expiresAt: parsed.expiresAt });
      } catch {
        // 损坏文件跳过，留给人工排查。
      }
    }
    return out;
  }

  async sweep(): Promise<number> {
    const entries = await import('node:fs/promises').then((fs) => fs.readdir(this.directory));
    let removed = 0;
    for (const entry of entries) {
      if (!entry.endsWith('.json')) {
        continue;
      }
      try {
        const text = await readFile(path.join(this.directory, entry), 'utf8');
        const parsed = JSON.parse(text) as { expiresAt: number | null };
        if (parsed.expiresAt !== null && parsed.expiresAt <= this.now()) {
          await rm(path.join(this.directory, entry), { force: true });
          removed += 1;
        }
      } catch {
        // 损坏文件留给人工排查，不自动删除。
      }
    }
    return removed;
  }
}
