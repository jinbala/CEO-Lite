import { createLogger } from '../../compute/src/core/logger.js';
import { createComputeAlertSender, createWebhookAlertSender } from './alerts.js';
import { type BridgeAppConfig, loadBridgeConfig, validateBridgeConfig } from './config.js';
import { type ConnectionTracker, classifySdkLog, createConnectionTracker } from './connection.js';
import type { AppRole } from './events.js';
import { backoffDelay } from './events.js';
import { createForwarder } from './forwarder.js';
import { type BridgeHandler, createBridgeHandler } from './handler.js';
import { buildHealthSnapshot, startHealthServer } from './health.js';
import { describeError } from './json.js';
import { createLarkConnection, type LarkConnection } from './lark.js';
import { createStateClient } from './state-client.js';

/** 连接状态巡检间隔：断线 2 分钟告警要在 2 分钟后尽快发出。 */
const TRACKER_TICK_MS = 30_000;
/** 启动失败后台重连的最大次数，超过就只靠 SDK 自身重连 + 告警。 */
const MAX_START_ATTEMPTS = 10;

interface AppRuntime {
  app: BridgeAppConfig;
  tracker: ConnectionTracker;
  handler: BridgeHandler;
  connection: LarkConnection;
}

async function connect(
  runtime: AppRuntime,
  logger: ReturnType<typeof createLogger>,
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_START_ATTEMPTS; attempt += 1) {
    try {
      await runtime.connection.start({
        onMessage: async (raw) => {
          const outcome = await runtime.handler.handle(raw);
          runtime.tracker.recordEvent();
          logger.debug({ event: 'bridge.handled', appRole: runtime.app.role, outcome });
        },
        onCardAction: async (raw) => {
          const outcome = await runtime.handler.handle(raw);
          runtime.tracker.recordEvent();
          logger.debug({ event: 'bridge.handled', appRole: runtime.app.role, outcome });
        },
      });
      await runtime.tracker.markConnected();
      return;
    } catch (error) {
      runtime.tracker.markDisconnected('start_failed');
      logger.error({
        event: 'bridge.start_failed',
        appRole: runtime.app.role,
        attempt,
        error: describeError(error),
      });
      if (attempt < MAX_START_ATTEMPTS) {
        await new Promise<void>((resolve) => setTimeout(resolve, backoffDelay(attempt)));
      }
    }
  }
}

async function main(): Promise<void> {
  const { config, skipped } = loadBridgeConfig();
  const logger = createLogger({ module: 'bridge', level: config.logLevel });

  for (const item of skipped) {
    logger.warn({ event: 'bridge.app_skipped', appRole: item.role, reason: item.reason });
  }
  const problems = validateBridgeConfig(config);
  if (problems.length > 0) {
    for (const problem of problems) {
      logger.error({ event: 'bridge.config_invalid', problem });
    }
    throw new Error(`桥接进程配置不完整：${problems.join('；')}`);
  }

  const state = createStateClient({
    baseUrl: config.computeBaseUrl,
    ...(config.computeAuthToken.length > 0 ? { authToken: config.computeAuthToken } : {}),
    logger,
  });
  const forward = createForwarder({
    url: config.forwardUrl,
    timeoutMs: config.forwardTimeoutMs,
    ...(config.sharedToken.length > 0 ? { token: config.sharedToken } : {}),
    logger,
  });
  const computeAlert = createComputeAlertSender({
    baseUrl: config.computeBaseUrl,
    ...(config.computeAuthToken.length > 0 ? { authToken: config.computeAuthToken } : {}),
    logger,
  });
  const webhookAlert = createWebhookAlertSender({ url: config.alertWebhookUrl, logger });

  const trackers = new Map<AppRole, ConnectionTracker>();
  const runtimes: AppRuntime[] = config.apps.map((app) => {
    const tracker = createConnectionTracker({
      appRole: app.role,
      clock: () => Date.now(),
      sendAlert: webhookAlert,
      logger,
    });
    trackers.set(app.role, tracker);
    const handler = createBridgeHandler({
      appRole: app.role,
      ownerOpenIds: config.ownerOpenIds,
      state,
      forward,
      alert: computeAlert,
      stateTtlSeconds: config.stateTtlSeconds,
      logger: logger.child({ appRole: app.role }),
    });
    const connection = createLarkConnection({
      appId: app.appId,
      appSecret: app.appSecret,
      logger: logger.child({ appRole: app.role }),
      onLog: (message: string) => {
        const signal = classifySdkLog(message);
        if (signal === 'connected') {
          void tracker.markConnected();
        } else if (signal === 'disconnected') {
          tracker.markDisconnected('sdk_log');
        }
      },
    });
    return { app, tracker, handler, connection };
  });

  const health = await startHealthServer({
    port: config.healthPort,
    snapshot: () =>
      buildHealthSnapshot(
        [...trackers.entries()].map(([role, tracker]) => ({
          role,
          state: tracker.snapshot(),
        })),
      ),
  });
  logger.info({ event: 'bridge.health_listening', port: health.port });

  await Promise.all(runtimes.map((runtime) => connect(runtime, logger)));

  const tickTimer = setInterval(() => {
    for (const [role, tracker] of trackers) {
      void tracker.tick().then((action) => {
        if (action !== 'none') {
          logger.info({ event: 'bridge.connection_alert', appRole: role, action });
        }
      });
    }
  }, TRACKER_TICK_MS);
  tickTimer.unref();
  const tickHandle = tickTimer;

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ event: 'bridge.shutdown', signal });
    clearInterval(tickHandle);
    for (const runtime of runtimes) {
      try {
        runtime.connection.close();
      } catch (error) {
        logger.warn({
          event: 'bridge.close_failed',
          appRole: runtime.app.role,
          error: describeError(error),
        });
      }
    }
    await health.close();
    await Promise.all(runtimes.map((runtime) => runtime.handler.pending()));
    logger.info({ event: 'bridge.stopped' });
  };

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM').then(() => process.exit(0));
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT').then(() => process.exit(0));
  });
}

void main().catch((error: unknown) => {
  process.stderr.write(`桥接进程启动失败：${describeError(error)}\n`);
  process.exit(1);
});
