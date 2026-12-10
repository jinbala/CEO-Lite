import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../compute/src/core/config.js';

describe('config', () => {
  it('loads defaults, file schemas and roles', () => {
    const config = loadConfig({ env: {} });
    expect(config.params.restockCycleDays).toBe(10);
    expect(config.params.safetyDays).toBe(3);
    expect(config.paramVersion).toMatch(/^[0-9a-f]{8}$/);
    const inventory = config.fileSchemas.types.find((type) => type.id === 'inventory');
    expect(inventory?.prefix).toBe('库存全量_');
    expect(inventory?.columns['SKU ID']?.field).toBe('skuId');
    expect(config.roles.map((role) => role.id)).toEqual(['ops', 'secretary', 'docs']);
  });

  it('reads env secrets without exposing them elsewhere', () => {
    const config = loadConfig({
      env: { FEISHU_APP_A_ID: 'cli_a', FEISHU_APP_A_SECRET: 's', OWNER_OPEN_IDS: 'ou_1, ou_2' },
    });
    expect(config.env.feishuApps.A).toEqual({ id: 'cli_a', secret: 's' });
    expect(config.env.ownerOpenIds).toEqual(['ou_1', 'ou_2']);
    expect(config.env.computePort).toBe(8790);
  });
});
