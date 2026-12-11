import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { uploadBackup } from '../../deploy/scripts/feishu-upload.mjs';

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

async function withTempArchive(contents) {
  const directory = await mkdtemp(path.join(tmpdir(), 'ceo-lite-feishu-upload-'));
  const filePath = path.join(directory, 'backup-20261211-033000.tar.gz');
  await writeFile(filePath, contents);
  return { directory, filePath };
}

test('upload_all 使用 multipart、folder_token、文件名，并保留最近 7 份', async () => {
  const { directory, filePath } = await withTempArchive('verified-archive-bytes');
  const calls = [];
  let listCount = 0;
  const oldFiles = [];
  for (let day = 10; day >= 3; day -= 1) {
    oldFiles.push({
      name: `backup-202612${String(day).padStart(2, '0')}-000000.tar.gz`,
      token: `old-${day}`,
      type: 'file',
      size: 10,
    });
  }

  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes('/open-apis/auth/v3/tenant_access_token/internal')) {
      return jsonResponse({ code: 0, tenant_access_token: 'tenant-token', expire: 7200 });
    }
    if (url.includes('/open-apis/drive/v1/files/upload_all')) {
      return jsonResponse({ code: 0, data: { file_token: 'new-file-token' } });
    }
    if (url.includes('/open-apis/drive/v1/files?')) {
      listCount += 1;
      const files =
        listCount === 1
          ? []
          : [
              {
                name: 'backup-20261211-033000.tar.gz',
                token: 'new-file-token',
                type: 'file',
                size: 22,
              },
              ...oldFiles,
            ];
      return jsonResponse({ code: 0, data: { files, has_more: false } });
    }
    if (url.includes('/open-apis/drive/v1/files/') && init.method === 'DELETE') {
      return jsonResponse({ code: 0, data: {} });
    }
    throw new Error(`Unexpected request: ${init.method ?? 'GET'} ${url}`);
  };

  try {
    const result = await uploadBackup({
      filePath,
      folderToken: 'fld-private-backup',
      appId: 'cli_system_app',
      appSecret: 'system-app-secret',
      baseUrl: 'https://open.feishu.cn',
      keep: 7,
      fetchImpl,
    });

    const authCall = calls[0];
    assert.match(authCall.url, /tenant_access_token\/internal$/);
    assert.equal(authCall.init.method, 'POST');
    assert.deepEqual(JSON.parse(authCall.init.body), {
      app_id: 'cli_system_app',
      app_secret: 'system-app-secret',
    });

    const uploadCall = calls.find((call) => call.url.endsWith('/drive/v1/files/upload_all'));
    assert.ok(uploadCall, 'should call upload_all');
    assert.equal(uploadCall.init.method, 'POST');
    assert.equal(uploadCall.init.headers.authorization, 'Bearer tenant-token');
    assert.ok(uploadCall.init.body instanceof FormData, 'upload body should be multipart FormData');
    assert.equal(uploadCall.init.body.get('file_name'), 'backup-20261211-033000.tar.gz');
    assert.equal(uploadCall.init.body.get('parent_type'), 'explorer');
    assert.equal(uploadCall.init.body.get('parent_node'), 'fld-private-backup');
    assert.equal(uploadCall.init.body.get('folder_token'), 'fld-private-backup');
    assert.equal(uploadCall.init.body.get('size'), '22');
    const uploadedFile = uploadCall.init.body.get('file');
    assert.equal(uploadedFile.name, 'backup-20261211-033000.tar.gz');
    assert.equal(await uploadedFile.text(), 'verified-archive-bytes');

    assert.equal(result.uploaded, true);
    assert.equal(result.duplicate, false);
    assert.equal(result.fileToken, 'new-file-token');
    assert.equal(result.kept, 7);

    const deletes = calls.filter(
      (call) => call.url.includes('/drive/v1/files/') && call.init.method === 'DELETE',
    );
    assert.equal(deletes.length, 2);
    assert.deepEqual(deletes.map((call) => call.url).sort(), [
      'https://open.feishu.cn/open-apis/drive/v1/files/old-3?type=file',
      'https://open.feishu.cn/open-apis/drive/v1/files/old-4?type=file',
    ]);
    assert.deepEqual(result.deleted.slice().sort(), [
      'backup-20261203-000000.tar.gz',
      'backup-20261204-000000.tar.gz',
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('同名备份已存在时跳过上传，只做保留份数清理（幂等）', async () => {
  const { directory, filePath } = await withTempArchive('already-uploaded');
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes('/open-apis/auth/v3/tenant_access_token/internal')) {
      return jsonResponse({ code: 0, tenant_access_token: 'tenant-token', expire: 7200 });
    }
    if (url.includes('/open-apis/drive/v1/files?')) {
      return jsonResponse({
        code: 0,
        data: {
          files: [
            {
              name: 'backup-20261211-033000.tar.gz',
              token: 'existing-file-token',
              type: 'file',
              size: 15,
            },
          ],
          has_more: false,
        },
      });
    }
    if (url.includes('/open-apis/drive/v1/files/upload_all')) {
      throw new Error('upload should be skipped for an existing file name');
    }
    throw new Error(`Unexpected request: ${init.method ?? 'GET'} ${url}`);
  };

  try {
    const result = await uploadBackup({
      filePath,
      folderToken: 'fld-private-backup',
      appId: 'cli_system_app',
      appSecret: 'system-app-secret',
      keep: 7,
      fetchImpl,
    });
    assert.equal(result.uploaded, false);
    assert.equal(result.duplicate, true);
    assert.equal(result.kept, 1);
    assert.deepEqual(result.deleted, []);
    assert.equal(
      calls.some((call) => call.url.endsWith('/drive/v1/files/upload_all')),
      false,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('tenant token 被拒绝时抛错且不上传文件', async () => {
  const { directory, filePath } = await withTempArchive('never-uploaded');
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes('/open-apis/auth/v3/tenant_access_token/internal')) {
      return jsonResponse({ code: 10003, msg: 'invalid app_secret' });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    await assert.rejects(
      uploadBackup({
        filePath,
        folderToken: 'fld-private-backup',
        appId: 'cli_system_app',
        appSecret: 'wrong-secret',
        keep: 7,
        fetchImpl,
      }),
      /获取 tenant_access_token 失败/,
    );
    assert.equal(
      calls.some((call) => call.url.endsWith('/drive/v1/files/upload_all')),
      false,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('保留份数必须是正整数', async () => {
  await assert.rejects(
    uploadBackup({
      filePath: 'backup-20261211-033000.tar.gz',
      folderToken: 'fld-private-backup',
      appId: 'cli_system_app',
      appSecret: 'secret',
      keep: 0,
      fetchImpl: async () => jsonResponse({ code: 0 }),
    }),
    /保留份数必须为正整数/,
  );
});
