/** 进程入口：loadConfig → 真实依赖装配 → 监听内网地址（X-08、K-03）。 */
import path from 'node:path';
import { loadConfig } from '../core/config.js';
import { BitableClient } from '../core/feishu/bitable.js';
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
