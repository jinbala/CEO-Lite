import { describe, expect, it } from 'vitest';
import {
  buildBridgeConfig,
  DEFAULT_HEALTH_PORT,
  requiredAppsFromRoles,
  validateBridgeConfig,
} from '../../bridge/src/config.js';

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    FEISHU_APP_A_ID: 'app_a',
    FEISHU_APP_A_SECRET: 'secret_a',
    FEISHU_APP_B_ID: 'app_b',
    FEISHU_APP_B_SECRET: 'secret_b',
    FEISHU_APP_C_ID: 'app_c',
    FEISHU_APP_C_SECRET: 'secret_c',
    OWNER_OPEN_IDS: 'ou_owner',
    N8N_BRIDGE_WEBHOOK_URL: 'http://n8n.local/webhook/bridge',
    COMPUTE_HOST: '127.0.0.1',
    COMPUTE_PORT: '8790',
    COMPUTE_AUTH_TOKEN: 'compute-token',
    BRIDGE_SHARED_TOKEN: 'shared',
    ALERT_WEBHOOK_URL: 'http://n8n.local/webhook/alert',
    ...overrides,
  };
}

describe('requiredAppsFromRoles', () => {
  it('只取 A/B/C 并去重排序，应用 S 不开长连接（F6-02）', () => {
    expect(requiredAppsFromRoles([{ app: 'B' }, { app: 'A' }, { app: 'S' }, { app: 'A' }])).toEqual(
      ['A', 'B'],
    );
  });
});

describe('buildBridgeConfig', () => {
  it('全部配置来自环境变量，不写死应用与 URL', () => {
    const { config, skipped } = buildBridgeConfig(env(), ['A', 'B', 'C']);
    expect(skipped).toHaveLength(0);
    expect(config.apps).toEqual([
      { role: 'A', appId: 'app_a', appSecret: 'secret_a' },
      { role: 'B', appId: 'app_b', appSecret: 'secret_b' },
      { role: 'C', appId: 'app_c', appSecret: 'secret_c' },
    ]);
    expect(config.forwardUrl).toBe('http://n8n.local/webhook/bridge');
    expect(config.computeBaseUrl).toBe('http://127.0.0.1:8790');
    expect(config.sharedToken).toBe('shared');
    expect(config.healthPort).toBe(DEFAULT_HEALTH_PORT);
    expect(config.stateTtlSeconds).toBe(7 * 24 * 60 * 60);
    expect(validateBridgeConfig(config)).toEqual([]);
  });

  it('缺凭证的应用被跳过，健康端口可覆盖', () => {
    const { config, skipped } = buildBridgeConfig(
      env({ FEISHU_APP_C_SECRET: '', BRIDGE_HEALTH_PORT: '9999' }),
      ['A', 'B', 'C'],
    );
    expect(config.apps.map((app) => app.role)).toEqual(['A', 'B']);
    expect(skipped).toEqual([{ role: 'C', reason: '缺少 FEISHU_APP_C_ID / FEISHU_APP_C_SECRET' }]);
    expect(config.healthPort).toBe(9999);
  });

  it('缺关键项时校验报错（不静默启动）', () => {
    const { config } = buildBridgeConfig(env({ OWNER_OPEN_IDS: '', N8N_BRIDGE_WEBHOOK_URL: '' }), [
      'A',
    ]);
    const problems = validateBridgeConfig(config);
    expect(problems).toHaveLength(2);
  });
});
