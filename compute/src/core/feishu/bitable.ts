/** M-04 表格读写：分页读取、按唯一键批量 upsert、批量追加、整表替换（E-06/E-17）。 */
import { AppError, withRetry } from '../errors.js';
import type { FieldValue } from '../types.js';

export interface BitableRecord {
  recordId: string;
  fields: Record<string, FieldValue | undefined>;
}

export interface BitableClientOptions {
  appToken: string;
  token: () => Promise<string>;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  /** 单批条数，飞书上限 500（V3 实测后再调）。 */
  batchSize?: number;
}

interface RawRecord {
  record_id?: string;
  fields?: Record<string, unknown>;
}

interface ListResponse {
  code?: number;
  msg?: string;
  data?: {
    items?: RawRecord[];
    has_more?: boolean;
    page_token?: string;
    total?: number;
  };
}

interface WriteResponse {
  code?: number;
  msg?: string;
  data?: { records?: RawRecord[] };
}

const DEFAULT_BASE_URL = 'https://open.feishu.cn';
const DEFAULT_BATCH_SIZE = 500;
const MAX_PAGES = 2000;

function toFields(
  raw: Record<string, unknown> | undefined,
): Record<string, FieldValue | undefined> {
  const fields: Record<string, FieldValue | undefined> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (value === null || value === undefined) {
      fields[key] = null;
      continue;
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      fields[key] = value;
      continue;
    }
    if (Array.isArray(value)) {
      const text = value
        .map((item) =>
          typeof item === 'object' && item !== null && 'text' in item
            ? String((item as { text: unknown }).text)
            : String(item),
        )
        .join('');
      fields[key] = text;
      continue;
    }
    fields[key] = JSON.stringify(value);
  }
  return fields;
}

export function recordKey(
  fields: Record<string, FieldValue | undefined>,
  keyFields: string[],
): string {
  return keyFields.map((field) => String(fields[field] ?? '')).join('\u0000');
}

export class BitableClient {
  private readonly appToken: string;
  private readonly token: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly batchSize: number;

  constructor(options: BitableClientOptions) {
    this.appToken = options.appToken;
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  }

  private tablePath(tableId: string): string {
    return `${this.baseUrl}/open-apis/bitable/v1/apps/${this.appToken}/tables/${tableId}`;
  }

  private async request<T>(url: string, init: RequestInit): Promise<T> {
    const response = await withRetry(
      async () => {
        const result = await this.fetchImpl(url, init);
        if (result.status === 429 || result.status >= 500) {
          throw new AppError('upstream_failed', `多维表格接口失败：HTTP ${result.status}`, {
            retryable: true,
          });
        }
        return result;
      },
      { attempts: 3 },
    );
    const body = (await response.json()) as T & { code?: number; msg?: string };
    if (body.code !== undefined && body.code !== 0) {
      throw new AppError(
        'upstream_failed',
        `多维表格接口返回错误：${body.code} ${body.msg ?? ''}`,
        { details: { code: body.code } },
      );
    }
    return body;
  }

  /** 分页读取全表（E-17：用分页批量，不逐行）。 */
  async readAll(tableId: string): Promise<BitableRecord[]> {
    const records: BitableRecord[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = new URLSearchParams({ page_size: '500' });
      if (pageToken !== undefined && pageToken !== '') {
        params.set('page_token', pageToken);
      }
      const body = await this.request<ListResponse>(
        `${this.tablePath(tableId)}/records?${params.toString()}`,
        { method: 'GET', headers: await this.headers() },
      );
      for (const item of body.data?.items ?? []) {
        if (item.record_id === undefined) {
          continue;
        }
        records.push({ recordId: item.record_id, fields: toFields(item.fields) });
      }
      pageToken = body.data?.page_token;
      if (body.data?.has_more !== true || pageToken === undefined || pageToken === '') {
        return records;
      }
    }
    throw new AppError('upstream_failed', `分页读取超过 ${MAX_PAGES} 页，疑似接口异常`);
  }

  async batchCreate(
    tableId: string,
    rows: Array<Record<string, FieldValue | undefined>>,
  ): Promise<number> {
    let created = 0;
    for (const chunk of this.chunks(rows)) {
      const body = await this.request<WriteResponse>(
        `${this.tablePath(tableId)}/records/batch_create`,
        {
          method: 'POST',
          headers: await this.headers(),
          body: JSON.stringify({ records: chunk.map((fields) => ({ fields })) }),
        },
      );
      created += body.data?.records?.length ?? chunk.length;
    }
    return created;
  }

  async batchUpdate(
    tableId: string,
    rows: Array<{ recordId: string; fields: Record<string, FieldValue | undefined> }>,
  ): Promise<number> {
    let updated = 0;
    for (const chunk of this.chunks(rows)) {
      const body = await this.request<WriteResponse>(
        `${this.tablePath(tableId)}/records/batch_update`,
        {
          method: 'POST',
          headers: await this.headers(),
          body: JSON.stringify({
            records: chunk.map((row) => ({ record_id: row.recordId, fields: row.fields })),
          }),
        },
      );
      updated += body.data?.records?.length ?? chunk.length;
    }
    return updated;
  }

  async batchDelete(tableId: string, recordIds: string[]): Promise<number> {
    let deleted = 0;
    for (const chunk of this.chunks(recordIds)) {
      await this.request<WriteResponse>(`${this.tablePath(tableId)}/records/batch_delete`, {
        method: 'POST',
        headers: await this.headers(),
        body: JSON.stringify({ records: chunk }),
      });
      deleted += chunk.length;
    }
    return deleted;
  }

  /** 按唯一键 upsert：已存在就更新，不存在就新增（E-23 幂等）。 */
  async upsert(
    tableId: string,
    rows: Array<Record<string, FieldValue | undefined>>,
    keyFields: string[],
  ): Promise<{ created: number; updated: number }> {
    const existing = await this.readAll(tableId);
    const idByKey = new Map<string, string>();
    for (const record of existing) {
      idByKey.set(recordKey(record.fields, keyFields), record.recordId);
    }
    const updates: Array<{ recordId: string; fields: Record<string, FieldValue | undefined> }> = [];
    const creates: Array<Record<string, FieldValue | undefined>> = [];
    for (const row of rows) {
      const recordId = idByKey.get(recordKey(row, keyFields));
      if (recordId === undefined) {
        creates.push(row);
      } else {
        updates.push({ recordId, fields: row });
      }
    }
    const updated = updates.length === 0 ? 0 : await this.batchUpdate(tableId, updates);
    const created = creates.length === 0 ? 0 : await this.batchCreate(tableId, creates);
    return { created, updated };
  }

  private chunks<T>(items: T[]): T[][] {
    const out: T[][] = [];
    for (let index = 0; index < items.length; index += this.batchSize) {
      out.push(items.slice(index, index + this.batchSize));
    }
    return out;
  }

  private async headers(): Promise<Record<string, string>> {
    return {
      authorization: `Bearer ${await this.token()}`,
      'content-type': 'application/json; charset=utf-8',
    };
  }
}
