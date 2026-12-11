#!/usr/bin/env node
/**
 * 用系统应用（S）的 tenant_access_token 把备份上传到飞书云空间私有文件夹（F9-13）。
 * 只使用 Node 22 内置的 fetch / FormData / Blob，不依赖额外 SDK。
 *
 * 必填环境变量：
 *   FEISHU_APP_S_ID / FEISHU_APP_S_SECRET
 *   FEISHU_BACKUP_FOLDER_TOKEN
 * 可选环境变量：
 *   FEISHU_BASE_URL（默认 https://open.feishu.cn）
 *   BACKUP_CLOUD_KEEP（默认 7）
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_BASE_URL = 'https://open.feishu.cn';
const DEFAULT_KEEP = 7;
const ARCHIVE_NAME = /^backup-\d{8}-\d{6}\.tar\.gz$/;

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 429/5xx 和网络错误重试，其它响应原样返回（E-22）。 */
async function request(fetchImpl, url, init, options = {}) {
  const attempts = options.attempts ?? 3;
  const delayMs = options.delayMs ?? 250;
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, init);
      if ((response.status === 429 || response.status >= 500) && attempt < attempts) {
        await sleep(delayMs * attempt);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await sleep(delayMs * attempt);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('飞书请求失败');
}

async function readJson(response, context) {
  try {
    return await response.json();
  } catch {
    throw new Error(`${context}：响应不是 JSON`);
  }
}

function assertFolderToken(folderToken) {
  if (typeof folderToken !== 'string' || folderToken.trim().length === 0) {
    throw new Error('缺少飞书私有文件夹 token（FEISHU_BACKUP_FOLDER_TOKEN）');
  }
  return folderToken.trim();
}

export async function getTenantToken(options) {
  const appId = options.appId ?? '';
  const appSecret = options.appSecret ?? '';
  if (appId.length === 0 || appSecret.length === 0) {
    throw new Error('缺少 FEISHU_APP_S_ID / FEISHU_APP_S_SECRET');
  }
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const response = await request(
    options.fetchImpl ?? globalThis.fetch,
    `${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    },
    { attempts: options.attempts },
  );
  const body = await readJson(response, '获取 tenant_access_token');
  if (
    !response.ok ||
    body.code !== 0 ||
    typeof body.tenant_access_token !== 'string' ||
    body.tenant_access_token.length === 0
  ) {
    throw new Error(
      `获取 tenant_access_token 失败：HTTP ${response.status} code=${body.code ?? '?'} msg=${body.msg ?? ''}`,
    );
  }
  return body.tenant_access_token;
}

/** 列出私有文件夹下的文件；只读取元数据，不记录凭证。 */
export async function listFolderFiles(options) {
  const folderToken = assertFolderToken(options.folderToken);
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const files = [];
  let pageToken = '';
  for (let page = 0; page < (options.maxPages ?? 50); page += 1) {
    const query = new URLSearchParams({ folder_token: folderToken, page_size: '200' });
    if (pageToken.length > 0) {
      query.set('page_token', pageToken);
    }
    const response = await request(
      fetchImpl,
      `${baseUrl}/open-apis/drive/v1/files?${query.toString()}`,
      { headers: { authorization: `Bearer ${options.accessToken}` } },
      { attempts: options.attempts },
    );
    const body = await readJson(response, '列出云空间文件夹');
    if (!response.ok || body.code !== 0) {
      throw new Error(
        `列出云空间文件夹失败：HTTP ${response.status} code=${body.code ?? '?'} msg=${body.msg ?? ''}`,
      );
    }
    const data = typeof body.data === 'object' && body.data !== null ? body.data : {};
    if (Array.isArray(data.files)) {
      for (const item of data.files) {
        if (typeof item === 'object' && item !== null && typeof item.name === 'string') {
          files.push(item);
        }
      }
    }
    if (
      !data.has_more ||
      typeof data.next_page_token !== 'string' ||
      data.next_page_token.length === 0
    ) {
      break;
    }
    pageToken = data.next_page_token;
  }
  return files;
}

/**
 * upload_all 是 multipart 上传。parent_node 是飞书接口的字段名，值就是私有文件夹 token；
 * 同时带一个同值的 folder_token 字段，方便运维脚本与测试按文件夹 token 校验。
 */
export async function uploadFile(options) {
  const folderToken = assertFolderToken(options.folderToken);
  const fileName = path.basename(options.filePath);
  const bytes = await readFile(options.filePath);
  const form = new FormData();
  form.append('file_name', fileName);
  form.append('parent_type', 'explorer');
  form.append('parent_node', folderToken);
  form.append('folder_token', folderToken);
  form.append('size', String(bytes.byteLength));
  form.append('file', new Blob([bytes], { type: 'application/gzip' }), fileName);

  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const response = await request(
    options.fetchImpl ?? globalThis.fetch,
    `${baseUrl}/open-apis/drive/v1/files/upload_all`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${options.accessToken}` },
      body: form,
    },
    { attempts: options.attempts },
  );
  const body = await readJson(response, '上传备份到云空间');
  if (!response.ok || body.code !== 0) {
    throw new Error(
      `上传备份失败：HTTP ${response.status} code=${body.code ?? '?'} msg=${body.msg ?? ''}`,
    );
  }
  const data = typeof body.data === 'object' && body.data !== null ? body.data : {};
  return {
    fileName,
    size: bytes.byteLength,
    fileToken: typeof data.file_token === 'string' ? data.file_token : null,
  };
}

async function deleteFile(options) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const query = new URLSearchParams({ type: options.type ?? 'file' });
  const response = await request(
    options.fetchImpl ?? globalThis.fetch,
    `${baseUrl}/open-apis/drive/v1/files/${encodeURIComponent(options.fileToken)}?${query.toString()}`,
    {
      method: 'DELETE',
      headers: { authorization: `Bearer ${options.accessToken}` },
    },
    { attempts: options.attempts },
  );
  const body = await readJson(response, '删除云端旧备份');
  if (!response.ok || body.code !== 0) {
    throw new Error(
      `删除云端旧备份失败：HTTP ${response.status} code=${body.code ?? '?'} msg=${body.msg ?? ''}`,
    );
  }
}

/** 按文件名从新到旧保留 keep 份，只删除匹配 backup-*.tar.gz 的文件。 */
export async function pruneCloudBackups(options) {
  const keep = options.keep ?? DEFAULT_KEEP;
  const archives = options.files
    .filter((item) => typeof item.name === 'string' && ARCHIVE_NAME.test(item.name))
    .slice()
    .sort((left, right) => (left.name < right.name ? 1 : left.name > right.name ? -1 : 0));
  const keepNames = new Set(archives.slice(0, keep).map((item) => item.name));
  const removed = [];
  for (const item of archives) {
    if (keepNames.has(item.name)) {
      continue;
    }
    const fileToken = typeof item.token === 'string' ? item.token : '';
    if (fileToken.length === 0) {
      throw new Error(`云端备份缺少 file token，无法清理：${item.name}`);
    }
    await deleteFile({
      fileToken,
      type: typeof item.type === 'string' ? item.type : 'file',
      accessToken: options.accessToken,
      baseUrl: options.baseUrl,
      fetchImpl: options.fetchImpl,
      attempts: options.attempts,
    });
    removed.push(item.name);
  }
  return { removed, kept: Math.min(keep, archives.length) };
}

/** 上传一份备份并保留最近 keep 份；同名文件已存在时跳过上传（幂等）。 */
export async function uploadBackup(options) {
  const keep = options.keep ?? DEFAULT_KEEP;
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error('保留份数必须为正整数');
  }
  const filePath = options.filePath;
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw new Error('缺少待上传的备份文件路径');
  }
  const folderToken = assertFolderToken(options.folderToken);
  const accessToken = await getTenantToken({
    appId: options.appId,
    appSecret: options.appSecret,
    baseUrl: options.baseUrl,
    fetchImpl: options.fetchImpl,
    attempts: options.attempts,
  });
  const fileName = path.basename(filePath);
  const before = await listFolderFiles({
    folderToken,
    accessToken,
    baseUrl: options.baseUrl,
    fetchImpl: options.fetchImpl,
    attempts: options.attempts,
  });
  const existing = before.find((item) => item.name === fileName);

  let fileToken = typeof existing?.token === 'string' ? existing.token : null;
  let uploaded = false;
  if (existing === undefined) {
    const result = await uploadFile({
      filePath,
      folderToken,
      accessToken,
      baseUrl: options.baseUrl,
      fetchImpl: options.fetchImpl,
      attempts: options.attempts,
    });
    fileToken = result.fileToken ?? fileToken;
    uploaded = true;
  }

  const after = await listFolderFiles({
    folderToken,
    accessToken,
    baseUrl: options.baseUrl,
    fetchImpl: options.fetchImpl,
    attempts: options.attempts,
  });
  if (uploaded && !after.some((item) => item.name === fileName)) {
    after.push({ name: fileName, token: fileToken, type: 'file' });
  }
  const pruned = await pruneCloudBackups({
    files: after,
    keep,
    accessToken,
    baseUrl: options.baseUrl,
    fetchImpl: options.fetchImpl,
    attempts: options.attempts,
  });
  return {
    fileName,
    uploaded,
    duplicate: !uploaded,
    fileToken,
    deleted: pruned.removed,
    kept: pruned.kept,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '--file') {
      args.file = argv[++index];
    } else if (arg === '--folder') {
      args.folder = argv[++index];
    } else if (arg === '--keep') {
      args.keep = argv[++index];
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      'Usage: node deploy/scripts/feishu-upload.mjs --file <backup.tar.gz> [--keep 7] [--folder <token>]',
    );
    return;
  }
  const keepRaw = args.keep ?? process.env.BACKUP_CLOUD_KEEP ?? String(DEFAULT_KEEP);
  const keep = Number(keepRaw);
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error('--keep 必须为正整数');
  }
  const result = await uploadBackup({
    filePath: args.file ?? process.env.BACKUP_FILE ?? '',
    folderToken: args.folder ?? process.env.FEISHU_BACKUP_FOLDER_TOKEN ?? '',
    appId: process.env.FEISHU_APP_S_ID ?? '',
    appSecret: process.env.FEISHU_APP_S_SECRET ?? '',
    baseUrl: process.env.FEISHU_BASE_URL ?? DEFAULT_BASE_URL,
    keep,
  });
  console.log(
    JSON.stringify({
      event: 'cloud_upload_ok',
      file: result.fileName,
      uploaded: result.uploaded,
      duplicate: result.duplicate,
      deleted: result.deleted,
      kept: result.kept,
    }),
  );
}

const invokedDirectly =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: 'cloud_upload_failed', error: message }));
    process.exitCode = 1;
  });
}
