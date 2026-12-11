/** 进程入口：loadConfig → 真实依赖装配 → 监听内网地址（X-08、K-03）。 */
import path from 'node:path';
import { loadConfig } from '../core/config.js';
import { BitableClient } from '../core/feishu/bitable.js';
import { FeishuDocsClient } from '../core/feishu/docs.js';
import { SnapshotStore } from '../core/feishu/snapshot.js';
import { TokenCache } from '../core/feishu/token.js';
import { createLogger } from '../core/logger.js';
import { FileKvStore } from '../core/state/store.js';
import { createApp } from './app.js';

const config = loadConfig();
const logger = createLogger({ module: 'server', level: config.env.logLevel });
const store = new FileKvStore({ directory: path.join(config.env.dataDir, 'state') });
const snapshotStore = new SnapshotStore({ directory: path.join(config.env.dataDir, 'snapshots') });
const tokenCache = new TokenCache();

const app = createApp({
  config,
  store,
  tokenCache,
  snapshotStore,
  bitableFor: (_tableId: string) =>
    new BitableClient({
      appToken: config.env.bitableAppToken,
      token: () =>
        tokenCache.get('S', {
          appId: config.env.feishuApps.S.id,
          appSecret: config.env.feishuApps.S.secret,
        }),
    }),
  docsClient: new FeishuDocsClient({
    spaceId: config.env.knowledgeSpaceId,
    docBaseUrl: config.env.feishuDocBaseUrl,
    token: () =>
      tokenCache.get('C', {
        appId: config.env.feishuApps.C.id,
        appSecret: config.env.feishuApps.C.secret,
      }),
  }),
  sendMessage: async ({ app, receiveId, receiveIdType, text }) => {
    const credentials = config.env.feishuApps[app];
    if (credentials.id === '' || credentials.secret === '') {
      throw new Error(`缺少应用 ${app} 的 FEISHU_APP_${app}_ID/SECRET`);
    }
    const token = await tokenCache.get(app, {
      appId: credentials.id,
      appSecret: credentials.secret,
    });
    const response = await fetch(
      `https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify({
          receive_id: receiveId,
          msg_type: 'text',
          content: JSON.stringify({ text }),
        }),
      },
    );
    const payload = (await response.json()) as {
      code?: number;
      msg?: string;
      data?: { message_id?: string };
    };
    if (!response.ok || payload.code !== 0) {
      throw new Error(`发送失败：${payload.code ?? response.status} ${payload.msg ?? ''}`);
    }
    return payload.data?.message_id === undefined ? {} : { messageId: payload.data.message_id };
  },
  clock: () => new Date(),
  logger,
  version: '0.1.0',
});

app.server.listen(config.env.computePort, config.env.computeHost, () => {
  logger.info({
    event: 'server.listen',
    host: config.env.computeHost,
    port: config.env.computePort,
  });
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ event: 'server.shutdown', signal });
  await app.close();
  process.exit(0);
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
