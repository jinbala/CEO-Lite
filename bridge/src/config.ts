import { readFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { type AppEnv, loadEnv } from '../../compute/src/core/config.js';
import { type AppRole, DEDUPE_TTL_SECONDS } from './events.js';

export const DEFAULT_HEALTH_PORT = 8791;
/** 三个对话角色（F6-02）；应用 S 是定时任务用，不开长连接。 */
export const CONVERSATION_ROLES: readonly AppRole[] = ['A', 'B', 'C'];

export interface BridgeAppConfig {
  role: AppRole;
  appId: string;
  appSecret: string;
}

export interface SkippedApp {
  role: AppRole;
  reason: string;
}

export interface BridgeConfig {
  apps: BridgeAppConfig[];
  ownerOpenIds: string[];
  forwardUrl: string;
  forwardTimeoutMs: number;
  sharedToken: string;
  computeBaseUrl: string;
  computeAuthToken: string;
  alertWebhookUrl: string;
  healthPort: number;
  logLevel: AppEnv['logLevel'];
  stateTtlSeconds: number;
  dataDir: string;
}

export interface BridgeConfigResult {
  config: BridgeConfig;
  skipped: SkippedApp[];
}

/** roles.yaml 里 app=A/B/C 的角色，去重排序（EP-F6-04：加角色只加配置）。 */
export function requiredAppsFromRoles(roles: ReadonlyArray<{ app: string }>): AppRole[] {
  const apps = new Set<AppRole>();
  for (const role of roles) {
    if (role.app === 'A' || role.app === 'B' || role.app === 'C') {
      apps.add(role.app);
    }
  }
  return [...apps].sort();
}

export function readRoleApps(rolesFile: string): Array<{ id: string; app: string }> {
  try {
    const parsed = YAML.parse(readFileSync(rolesFile, 'utf8')) as unknown;
    const container: { roles?: unknown } =
      typeof parsed === 'object' && parsed !== null ? (parsed as { roles?: unknown }) : {};
    const roles = Array.isArray(container.roles) ? container.roles : [];
    return roles.flatMap((item: unknown) => {
      if (typeof item !== 'object' || item === null) {
        return [];
      }
      const role = item as { id?: unknown; app?: unknown };
      if (typeof role.id !== 'string' || typeof role.app !== 'string') {
        return [];
      }
      return [{ id: role.id, app: role.app }];
    });
  } catch {
    return [];
  }
}

export function buildBridgeConfig(
  env: NodeJS.ProcessEnv,
  apps: readonly AppRole[],
): BridgeConfigResult {
  const base = loadEnv(env);
  const skipped: SkippedApp[] = [];
  const configured: BridgeAppConfig[] = [];
  for (const role of apps) {
    const credentials = base.feishuApps[role];
    if (credentials.id.length === 0 || credentials.secret.length === 0) {
      skipped.push({ role, reason: `缺少 FEISHU_APP_${role}_ID / FEISHU_APP_${role}_SECRET` });
      continue;
    }
    configured.push({ role, appId: credentials.id, appSecret: credentials.secret });
  }

  const rawPort = env['BRIDGE_HEALTH_PORT']?.trim();
  const parsedPort = rawPort === undefined || rawPort.length === 0 ? NaN : Number(rawPort);
  const healthPort =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536
      ? parsedPort
      : DEFAULT_HEALTH_PORT;

  return {
    config: {
      apps: configured,
      ownerOpenIds: base.ownerOpenIds,
      forwardUrl: base.n8nBridgeWebhookUrl,
      forwardTimeoutMs: base.n8nTimeoutMs,
      sharedToken: env['BRIDGE_SHARED_TOKEN']?.trim() ?? '',
      // 同容器内默认走 127.0.0.1；容器外部署时可用 COMPUTE_BASE_URL 覆盖。
      computeBaseUrl:
        env['COMPUTE_BASE_URL']?.trim() || `http://${base.computeHost}:${base.computePort}`,
      computeAuthToken: base.computeAuthToken,
      alertWebhookUrl: base.alertWebhookUrl,
      healthPort,
      logLevel: base.logLevel,
      stateTtlSeconds: DEDUPE_TTL_SECONDS,
      dataDir: base.dataDir,
    },
    skipped,
  };
}

/** 启动期配置检查：缺关键项直接拒绝启动，避免“静默不工作”。 */
export function validateBridgeConfig(config: BridgeConfig): string[] {
  const problems: string[] = [];
  if (config.apps.length === 0) {
    problems.push('没有可用的飞书应用配置（FEISHU_APP_A/B/C_ID、_SECRET）');
  }
  if (config.forwardUrl.length === 0) {
    problems.push('N8N_BRIDGE_WEBHOOK_URL 未配置');
  }
  if (config.ownerOpenIds.length === 0) {
    problems.push('OWNER_OPEN_IDS 未配置（G-02 只处理本人事件）');
  }
  return problems;
}

export function loadBridgeConfig(
  options: { env?: NodeJS.ProcessEnv; configDir?: string } = {},
): BridgeConfigResult {
  const env = options.env ?? process.env;
  const configDir =
    options.configDir ?? (env['CONFIG_DIR']?.trim() || path.join(process.cwd(), 'config'));
  const fromRoles = requiredAppsFromRoles(readRoleApps(path.join(configDir, 'roles.yaml')));
  return buildBridgeConfig(env, fromRoles.length > 0 ? fromRoles : CONVERSATION_ROLES);
}
