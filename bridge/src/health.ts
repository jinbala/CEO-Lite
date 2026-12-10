import { createServer, type Server } from 'node:http';
import type { AppConnectionState } from './connection.js';
import type { AppRole } from './events.js';

/** GET /healthz 的响应结构（F9-08 看门狗用）。 */
export interface AppHealth {
  connected: boolean;
  lastEventAt: string | null;
}

export interface HealthSnapshot {
  ok: boolean;
  apps: Record<string, AppHealth>;
}

export function buildHealthSnapshot(
  apps: ReadonlyArray<{ role: AppRole; state: AppConnectionState }>,
): HealthSnapshot {
  const entries: Record<string, AppHealth> = {};
  let ok = apps.length > 0;
  for (const app of apps) {
    entries[app.role] = { connected: app.state.connected, lastEventAt: app.state.lastEventAt };
    if (!app.state.connected) {
      ok = false;
    }
  }
  return { ok, apps: entries };
}

export interface HealthServer {
  port: number;
  close(): Promise<void>;
}

export async function startHealthServer(options: {
  port: number;
  snapshot: () => HealthSnapshot;
}): Promise<HealthServer> {
  const server: Server = createServer((request, response) => {
    const pathname = (request.url ?? '/').split('?')[0];
    if (request.method === 'GET' && pathname === '/healthz') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(options.snapshot()));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ok: false, error: 'not_found' }));
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };
    server.once('error', onError);
    server.listen(options.port, '0.0.0.0', () => {
      server.off('error', onError);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : options.port;

  return {
    port,
    close: (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      }),
  };
}
