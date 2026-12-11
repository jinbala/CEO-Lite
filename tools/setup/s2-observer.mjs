import { createHmac, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const ROLES = ['T1', 'T2'];
const HOST = '127.0.0.1';
const MAX_DURATION_SECONDS = 86_400;
const MAX_SAMPLES = 200_000;
const MAX_CREDENTIAL_BYTES = 16_384;
const SHUTDOWN_MS = 2_000;

const USAGE = `S-2 两测试应用观察器（Node.js >=22；实连仅支持 POSIX）
  node tools/setup/s2-observer.mjs --help
  node tools/setup/s2-observer.mjs --live --credentials <外部.json> --report <新报告.json>
    [--duration-seconds 86400] [--admin-port 0]

仅在隔离环境、确认凭据属于两个已订阅长连接的测试应用后使用 --live。
SDK 会执行飞书长连接握手/重连；工具不会注册应用、调用业务 API 或读取 .env。
凭据文件必须在仓库外，由当前用户持有且无组/其他用户权限（例如 chmod 600）：
  {"T1":{"appId":"…","appSecret":"…"},"T2":{"appId":"…","appSecret":"…"}}

固定采样窗口 1–86400 秒（含初次连接）；最多收集 200000 次回调，达上限则提前停止。
管理入口仅监听 127.0.0.1；0 为自动端口，启动时只输出绑定地址。
  GET  /report  返回当前脱敏统计
  POST /stop    需请求头 X-S2-Observer: stop，仅停止本观察器
亦可 SIGINT/SIGTERM 停止。结束时写入新建的本地 JSON 文件，不覆盖已有文件。
每次重启使用新的报告路径；不跨进程累计统计。

只采集 im.message.receive_v1。锁定的 SDK 1.57.0 长连接不支持 card.action.trigger 回调；回调不得计入该观察器。重复按同一应用内 event_id
统计首次以后的投递，无 ID 单列。ID 仅用于内存中的当次采样摘要，不进报告。
应答时长是本地回调入口至返回空对象前的单调时钟耗时，不是 SDK 发送或飞书收到 ACK 的时长；
P50/P95 使用 nearest-rank，空样本为 null。断线/恢复基于 SDK 1.57.0 的关闭/打开信号，
初次连接和主动停止不计作掉线/恢复，也不能用这些数据证明没有漏投或跨应用串扰。
本工具不执行断网或重启，不替代 S-2 的隔离 1 分钟断网、重启测试容器和外部应答留证。`;

function latencyStats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const n = sorted.length;
  return {
    mean: n ? sorted.reduce((sum, value) => sum + value, 0) / n : null,
    p50: n ? sorted[Math.ceil(n * 0.5) - 1] : null,
    p95: n ? sorted[Math.ceil(n * 0.95) - 1] : null,
    max: n ? sorted[n - 1] : null,
  };
}

function newAppStats() {
  return {
    total: 0,
    duplicates: 0,
    missingEventId: 0,
    disconnects: 0,
    recoveries: 0,
    connection: 'never_connected',
    lastReceivedAt: null,
    seen: new Set(),
    latencies: [],
  };
}

export function createStats() {
  const apps = { T1: newAppStats(), T2: newAppStats() };
  let count = 0;
  return {
    recordEvent({ role, receivedAt, eventDigest, ackMs }) {
      const app = apps[role];
      app.lastReceivedAt = receivedAt;
      app.total += 1;
      app.latencies.push(ackMs);
      if (eventDigest === null) app.missingEventId += 1;
      else if (app.seen.has(eventDigest)) app.duplicates += 1;
      else app.seen.add(eventDigest);
      return ++count;
    },
    markConnection(role, state) {
      const app = apps[role];
      if (state === 'open') {
        if (app.connection === 'disconnected') app.recoveries += 1;
        app.connection = 'connected';
      } else if (state === 'close' && app.connection === 'connected') {
        app.disconnects += 1;
        app.connection = 'disconnected';
      }
    },
    snapshot() {
      const summarize = ({ seen, latencies, lastReceivedAt, ...counts }) => ({
        ...counts,
        lastReceivedAt: lastReceivedAt === null ? null : new Date(lastReceivedAt).toISOString(),
        ackMs: latencyStats(latencies),
      });
      const { T1, T2 } = apps;
      return {
        overall: {
          total: count,
          duplicates: T1.duplicates + T2.duplicates,
          missingEventId: T1.missingEventId + T2.missingEventId,
          disconnects: T1.disconnects + T2.disconnects,
          recoveries: T1.recoveries + T2.recoveries,
          ackMs: latencyStats(T1.latencies.concat(T2.latencies)),
        },
        byApp: { T1: summarize(T1), T2: summarize(T2) },
      };
    },
  };
}

export function createAckHandler(role, digestKey, publish, accepting = () => true) {
  return (event) => {
    const at = performance.now();
    if (accepting()) {
      const receivedAt = Date.now();
      const id = [event?.event_id, event?.header?.event_id, event?.event?.event_id].find(
        (value) => typeof value === 'string' && value.trim() !== '',
      );
      let ackMs;
      setImmediate(() => {
        const eventDigest =
          id === undefined ? null : createHmac('sha256', digestKey).update(id).digest('hex');
        publish({ type: 'event', at, role, receivedAt, eventDigest, ackMs });
      });
      ackMs = performance.now() - at;
    }
    return {};
  };
}

export function classifyConnectionLog(args) {
  // LoggerProxy 1.57.0 passes one array. Compare exact tokens; never forward SDK logs.
  if (!Array.isArray(args) || args.length !== 2 || args[0] !== '[ws]') return null;
  if (args[1] === 'ws connect success') return 'open';
  if (args[1] === 'client closed') return 'close';
  return null;
}

export function registerObserverEvents(dispatcher, ack) {
  return dispatcher.register({ 'im.message.receive_v1': ack });
}

async function runWorker() {
  let accepting = true;
  const publish = (sample) => parentPort.postMessage(sample);
  parentPort.on('message', (command) => {
    if (command !== 'stop' || !accepting) return;
    accepting = false;
    // Flush observations already queued by callbacks before the parent terminates this worker.
    setImmediate(() => publish({ type: 'drained' }));
  });

  const { EventDispatcher, LoggerLevel, WSClient } = await import('@larksuiteoapi/node-sdk');
  if (!accepting) return;
  const key = randomBytes(32);
  const discard = () => {};
  const quietLogger = {
    trace: discard,
    debug: discard,
    info: discard,
    warn: discard,
    error: discard,
  };
  await Promise.all(
    ROLES.map((role) => {
      const client = new WSClient({
        ...workerData.credentials[role],
        autoReconnect: true,
        loggerLevel: LoggerLevel.debug,
        logger: {
          ...quietLogger,
          debug(args) {
            const state = classifyConnectionLog(args);
            if (accepting && state !== null)
              publish({ type: 'connection', at: performance.now(), role, state });
          },
        },
      });
      const ack = createAckHandler(role, key, publish, () => accepting);
      const eventDispatcher = registerObserverEvents(
        new EventDispatcher({ logger: quietLogger }),
        ack,
      );
      return client.start({ eventDispatcher });
    }),
  );
}

async function loadCredentials(path) {
  if (typeof process.getuid !== 'function') throw new Error('Unsupported credential permissions');
  if (extname(path).toLowerCase() !== '.json') throw new Error('Invalid credential path');
  const file = await realpath(path);
  const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)));
  const location = relative(root, file);
  const outside = isAbsolute(location) || location.startsWith(`..${sep}`);
  if (!outside || extname(file).toLowerCase() !== '.json')
    throw new Error('Invalid credential path');

  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid() ||
      (info.mode & 0o077) !== 0 ||
      info.nlink !== 1 ||
      info.size > MAX_CREDENTIAL_BYTES
    ) {
      throw new Error('Invalid credential permissions or size');
    }
    const bytes = await handle.read({ buffer: Buffer.alloc(MAX_CREDENTIAL_BYTES + 1) });
    if (bytes.bytesRead !== info.size) throw new Error('Credential size changed during read');
    const parsed = JSON.parse(bytes.buffer.toString('utf8', 0, bytes.bytesRead));
    const credentials = Object.fromEntries(
      ROLES.map((role) => {
        const { appId, appSecret } = parsed?.[role] ?? {};
        if (
          ![appId, appSecret].every((value) => typeof value === 'string' && /^\S+$/u.test(value))
        ) {
          throw new Error('Invalid credential fields');
        }
        return [role, { appId, appSecret }];
      }),
    );
    if (credentials.T1.appId === credentials.T2.appId)
      throw new Error('Test apps must be distinct');
    return credentials;
  } finally {
    await handle.close();
  }
}

export function adminAction({ method, url, headers }, address) {
  // Reject cross-origin browser requests and DNS rebinding. Local processes are trusted.
  if (headers.host !== address || headers.origin !== undefined) return null;
  if (method === 'GET' && url === '/report') return 'report';
  if (method === 'POST' && url === '/stop' && headers['x-s2-observer'] === 'stop') return 'stop';
  return null;
}

async function closeServer(server) {
  const timer = setTimeout(() => server.closeAllConnections(), SHUTDOWN_MS);
  try {
    await new Promise((done) => server.close(done));
  } finally {
    clearTimeout(timer);
  }
}

async function drainWorker(worker, drained) {
  let timer;
  try {
    worker.postMessage('stop');
    return await Promise.race([
      drained,
      new Promise((done) => {
        timer = setTimeout(() => done(false), SHUTDOWN_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    // WSClient 1.57.0 has no public close; terminate only this observer's SDK worker.
    await worker.terminate();
  }
}

async function observe({ credentialsPath, reportPath, durationSeconds, adminPort }) {
  const credentials = await loadCredentials(credentialsPath);
  const stats = createStats();
  const stopped = Promise.withResolvers();
  const drained = Promise.withResolvers();
  let stopReason = null;
  let startedAt = null;
  let endedAt = null;
  let deadline = Infinity;
  let cutoff = Infinity;
  let workerDrained = null;
  const stop = (reason) => {
    if (stopReason !== null) return;
    stopReason = reason;
    cutoff = Math.min(performance.now(), deadline);
    endedAt = new Date().toISOString();
    stopped.resolve();
  };
  const report = () => ({
    durationSeconds,
    startedAt,
    endedAt,
    stopReason,
    workerDrained,
    ackMeasurement: 'local_callback_return',
    ...stats.snapshot(),
  });

  let address;
  const server = createServer(
    { headersTimeout: 5_000, requestTimeout: 5_000, maxHeaderSize: 4096 },
    (req, res) => {
      const action = adminAction(req, address);
      res.setHeader('Connection', 'close');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      if (action === 'report') res.end(JSON.stringify(report()));
      else if (action === 'stop') {
        res.writeHead(202).end('{"stopping":true}');
        stop('management');
      } else res.writeHead(404).end('{}');
    },
  );
  const onInt = () => stop('SIGINT');
  const onTerm = () => stop('SIGTERM');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  let output;
  let worker;
  let timer;
  try {
    await new Promise((done, fail) => {
      server.once('error', fail);
      server.listen(adminPort, HOST, () => {
        server.off('error', fail);
        address = `${HOST}:${server.address().port}`;
        done();
      });
    });
    server.on('error', () => stop('management_error'));
    output = await open(reportPath, 'wx', 0o600);
    if (stopReason === null) {
      startedAt = new Date().toISOString();
      const windowMs = durationSeconds * 1000;
      deadline = performance.now() + windowMs;
      timer = setTimeout(() => stop('timeout'), windowMs);
      console.log(`S-2 observer management: http://${address}`);
      try {
        worker = new Worker(new URL(import.meta.url), {
          workerData: { s2Observer: true, credentials },
          execArgv: [],
          env: {},
          stdout: true,
          stderr: true,
        });
        worker.stdout.resume();
        worker.stderr.resume();
        worker.on('message', (sample) => {
          if (sample.type === 'drained') drained.resolve(true);
          else if (sample.type === 'worker_error') stop('worker_error');
          else if (sample.at < Math.min(deadline, cutoff)) {
            if (sample.type === 'connection') stats.markConnection(sample.role, sample.state);
            else if (sample.type === 'event' && stats.recordEvent(sample) === MAX_SAMPLES) {
              cutoff = sample.at;
              stop('sample_limit');
            }
          }
        });
        const workerFailed = () => {
          drained.resolve(false);
          stop('worker_error');
        };
        worker.on('error', workerFailed);
        worker.on('exit', workerFailed);
      } catch {
        stop('worker_error');
      }
    }
    await stopped.promise;
    clearTimeout(timer);
    const closing = closeServer(server);
    try {
      if (worker) workerDrained = await drainWorker(worker, drained.promise);
      await output.writeFile(`${JSON.stringify(report(), null, 2)}\n`);
      await output.sync();
    } finally {
      await closing;
    }
    if (workerDrained === false || ['worker_error', 'management_error'].includes(stopReason)) {
      process.exitCode = 1;
    }
  } finally {
    clearTimeout(timer);
    if (server.listening) await closeServer(server);
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
    await output?.close();
  }
}

function boundedInteger(value, min, max) {
  const n = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error('Invalid numeric option');
  }
  return n;
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      live: { type: 'boolean' },
      credentials: { type: 'string' },
      report: { type: 'string' },
      'duration-seconds': { type: 'string', default: String(MAX_DURATION_SECONDS) },
      'admin-port': { type: 'string', default: '0' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (
    !values.live ||
    !values.credentials ||
    !values.report ||
    extname(values.report).toLowerCase() !== '.json'
  ) {
    throw new Error('Required options missing or invalid');
  }
  await observe({
    credentialsPath: values.credentials,
    reportPath: values.report,
    durationSeconds: boundedInteger(values['duration-seconds'], 1, MAX_DURATION_SECONDS),
    adminPort: boundedInteger(values['admin-port'], 0, 65535),
  });
}

if (!isMainThread && workerData?.s2Observer === true) {
  runWorker().catch(() => parentPort.postMessage({ type: 'worker_error' }));
} else if (
  isMainThread &&
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  main().catch(() => {
    // Exceptions can contain credential fields, paths, connection URLs, or event data.
    console.error(
      'S-2 observer failed; verify options, file permissions, and local port (--help).',
    );
    process.exitCode = 1;
  });
}
