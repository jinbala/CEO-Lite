/** G-10：覆盖或替换大批数据前先把旧数据导出成文件，保留最近 N 份。 */
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface SnapshotStoreOptions {
  directory: string;
  /** 保留份数，默认 3 份（G-10）。 */
  keep?: number;
  now?: () => Date;
}

export class SnapshotStore {
  private readonly directory: string;
  private readonly keep: number;
  private readonly now: () => Date;

  constructor(options: SnapshotStoreOptions) {
    this.directory = options.directory;
    this.keep = options.keep ?? 3;
    this.now = options.now ?? (() => new Date());
  }

  /** 写临时文件后改名，校验通过才认为成功（F9-12 同款做法）。 */
  async save(table: string, records: unknown[]): Promise<string> {
    await mkdir(this.directory, { recursive: true });
    const stamp = this.now().toISOString().replace(/[:.]/g, '-');
    const safeTable = table.replace(/[^A-Za-z0-9_-]/g, '_');
    const target = path.join(this.directory, `${safeTable}-${stamp}.json`);
    const temporary = `${target}.part`;
    const payload = JSON.stringify({ table, savedAt: this.now().toISOString(), records });
    await writeFile(temporary, payload, 'utf8');
    // 重新读一遍确认文件完整，再改名（不删除未校验的文件）。
    const check = await import('node:fs/promises').then((fs) => fs.readFile(temporary, 'utf8'));
    if (check !== payload) {
      throw new Error(`快照校验失败：${temporary}`);
    }
    await rename(temporary, target);
    await this.prune(safeTable);
    return target;
  }

  private async prune(tablePrefix: string): Promise<void> {
    const entries = (await readdir(this.directory))
      .filter((name) => name.startsWith(`${tablePrefix}-`) && name.endsWith('.json'))
      .sort();
    const excess = entries.length - this.keep;
    for (let index = 0; index < excess; index += 1) {
      const name = entries[index];
      if (name !== undefined) {
        await rm(path.join(this.directory, name), { force: true });
      }
    }
  }
}
