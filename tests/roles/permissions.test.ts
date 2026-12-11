import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  authorize,
  authorizeAction,
  authorizeQuery,
  authorizeTable,
  buildRoleIndex,
  isRegistered,
  operableSet,
  permissionMatrix,
  registeredNames,
  registryFrom,
  RESOURCE_TYPES,
  type RoleSpec,
} from '../../compute/src/modules/roles/permissions.js';

const configPath = path.join(process.cwd(), 'config/roles.yaml');
const roles = (YAML.parse(readFileSync(configPath, 'utf8')) as { roles: RoleSpec[] }).roles;
const index = buildRoleIndex(roles);

const registered = registryFrom(
  registeredNames(index, 'query'),
  registeredNames(index, 'action'),
  registeredNames(index, 'table'),
);
const registry = {
  queries: registered.queries,
  actions: registered.actions,
  tables: registered.tables,
};

/** F7-02 ~ F7-04 的允许清单；表按“可操作”口径，任务表由任务动作隐含。 */
const EXPECTED: Record<string, { queries: string[]; actions: string[]; tables: string[] }> = {
  ops: {
    queries: [
      'topSales7d',
      'shopDailyRange',
      'platformProfitRange',
      'currentRestockList',
      'outOfStockSkc',
      'overstockSkc',
      'skcDetail',
    ],
    actions: ['createTask', 'queryTask'],
    tables: [
      'skcInventory',
      'focusSku',
      'shopDaily',
      'platformProfit',
      'salesStats',
      'restockList',
      'productMaster',
      'tasks',
    ],
  },
  secretary: {
    queries: ['taskList', 'activitySummary'],
    actions: ['createTask', 'completeTask', 'queryTask'],
    tables: ['tasks', 'activityLog', 'weeklyArchive'],
  },
  docs: {
    queries: ['docSearch'],
    actions: [],
    tables: ['knowledgeBase'],
  },
};

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

function permissionOf(role: RoleSpec) {
  const permission = index.get(role.id);
  if (permission === undefined) {
    throw new Error(`角色未进入索引：${role.id}`);
  }
  return permission;
}

function expectedFor(role: RoleSpec, type: 'query' | 'action' | 'table'): string[] {
  const fixed = EXPECTED[role.id];
  if (fixed !== undefined) {
    return type === 'query' ? fixed.queries : type === 'action' ? fixed.actions : fixed.tables;
  }
  return sorted(operableSet(permissionOf(role), type));
}

describe('角色注册表（F7-01、EP-F7-01）', () => {
  it('配置里包含本期 3 个角色，编号不重复', () => {
    expect(roles.map((role) => role.id)).toEqual(
      expect.arrayContaining(['docs', 'ops', 'secretary']),
    );
    expect(() => buildRoleIndex([...roles, roles[0] as RoleSpec])).toThrow(/角色编号重复/);
  });

  it('本期 3 个角色的配置与 F7-02 ~ F7-04 完全一致', () => {
    for (const role of roles) {
      const expected = EXPECTED[role.id];
      if (expected === undefined) {
        // 新增角色只校验结构，权限矩阵会自动包含它（AC-F7-8）。
        expect(role.name.length).toBeGreaterThan(0);
        expect(role.promptTemplate.length).toBeGreaterThan(0);
        continue;
      }
      expect(sorted(role.allowedQueries)).toEqual(sorted(expected.queries));
      expect(sorted(role.allowedActions)).toEqual(sorted(expected.actions));
      expect(sorted(operableSet(permissionOf(role), 'table'))).toEqual(sorted(expected.tables));
    }
  });

  it('运营助理能读经营表，但不能读任务日志、知识库（F7-02）', () => {
    for (const table of [
      'skcInventory',
      'focusSku',
      'shopDaily',
      'platformProfit',
      'salesStats',
      'restockList',
      'productMaster',
    ]) {
      expect(authorizeTable(index, 'ops', table, registry)).toMatchObject({ allowed: true });
    }
    expect(authorizeTable(index, 'ops', 'activityLog', registry)).toEqual({
      allowed: false,
      reason: 'not_allowed',
      code: 'table_denied',
    });
    expect(authorizeTable(index, 'ops', 'weeklyArchive', registry).allowed).toBe(false);
    expect(authorizeTable(index, 'ops', 'knowledgeBase', registry).allowed).toBe(false);
  });

  it('秘书助理能读任务与活动记录，但不能读经营数据和知识库（F7-03）', () => {
    for (const table of ['tasks', 'activityLog', 'weeklyArchive']) {
      expect(authorizeTable(index, 'secretary', table, registry).allowed).toBe(true);
    }
    for (const table of ['skcInventory', 'shopDaily', 'platformProfit', 'knowledgeBase']) {
      expect(authorizeTable(index, 'secretary', table, registry).allowed).toBe(false);
    }
  });

  it('资料助理只能读知识库，不能建任务、不能读经营数据（F7-04）', () => {
    expect(authorizeTable(index, 'docs', 'knowledgeBase', registry).allowed).toBe(true);
    for (const table of ['skcInventory', 'tasks', 'activityLog', 'salesStats']) {
      expect(authorizeTable(index, 'docs', table, registry).allowed).toBe(false);
    }
    for (const action of ['createTask', 'completeTask', 'queryTask']) {
      expect(authorizeAction(index, 'docs', action, registry).allowed).toBe(false);
    }
  });
});

describe('角色 × 资源 × 操作权限矩阵（EP-F7-05）', () => {
  it('角色 × 表 × 读操作与 F7-02 ~ F7-04 一致', () => {
    for (const role of roles) {
      for (const table of registry.tables) {
        const allowed = expectedFor(role, 'table').includes(table);
        expect(
          authorizeTable(index, role.id, table, registry),
          `${role.id} 读 ${table}`,
        ).toMatchObject({ allowed });
      }
    }
  });

  it('角色 × 查询 × 查询操作与允许清单一致', () => {
    for (const role of roles) {
      for (const query of registry.queries) {
        const allowed = expectedFor(role, 'query').includes(query);
        expect(
          authorizeQuery(index, role.id, query, registry),
          `${role.id} 查询 ${query}`,
        ).toMatchObject({ allowed });
      }
    }
  });

  it('角色 × 动作 × 执行操作与允许清单一致', () => {
    for (const role of roles) {
      for (const action of registry.actions) {
        const allowed = expectedFor(role, 'action').includes(action);
        expect(
          authorizeAction(index, role.id, action, registry),
          `${role.id} 执行 ${action}`,
        ).toMatchObject({ allowed });
      }
    }
  });

  it.each(RESOURCE_TYPES)('permissionMatrix 覆盖每个角色的全部 %s 登记资源', (type) => {
    const rows = permissionMatrix(index, registry);
    const names =
      type === 'query' ? registry.queries : type === 'action' ? registry.actions : registry.tables;
    expect(rows).toHaveLength(
      roles.length * (registry.queries.length + registry.actions.length + registry.tables.length),
    );
    for (const role of roles) {
      for (const name of names) {
        const row = rows.find(
          (item) => item.role === role.id && item.type === type && item.name === name,
        );
        expect(row, `${role.id}/${type}/${name} 未进入矩阵`).toBeDefined();
        expect(row?.allowed).toBe(
          type === 'query'
            ? authorizeQuery(index, role.id, name, registry).allowed
            : type === 'action'
              ? authorizeAction(index, role.id, name, registry).allowed
              : authorizeTable(index, role.id, name, registry).allowed,
        );
      }
    }
  });

  it('新增角色自动进入权限矩阵，无需改测试或代码（AC-F7-8）', () => {
    const extra: RoleSpec = {
      id: 'test-only',
      name: '测试角色',
      app: 'S',
      promptTemplate: 'prompts/test-only.md',
      readableTables: ['shopDaily', 'tasks'],
      allowedActions: ['createTask'],
      allowedQueries: ['shopDailyRange'],
    };
    const extended = buildRoleIndex([...roles, extra]);
    const rows = permissionMatrix(extended, registry).filter((row) => row.role === extra.id);
    expect(rows.length).toBe(
      registry.queries.length + registry.actions.length + registry.tables.length,
    );
    expect(authorizeQuery(extended, extra.id, 'shopDailyRange', registry).allowed).toBe(true);
    expect(authorizeQuery(extended, extra.id, 'topSales7d', registry).allowed).toBe(false);
    expect(authorizeTable(extended, extra.id, 'shopDaily', registry).allowed).toBe(true);
    expect(authorizeTable(extended, extra.id, 'salesStats', registry).allowed).toBe(false);
    expect(authorizeAction(extended, extra.id, 'createTask', registry).allowed).toBe(true);
    expect(authorizeAction(extended, extra.id, 'completeTask', registry).allowed).toBe(false);
  });
});

describe('未知与越权（F7-09、EP-F7-05；不信任调用方权限）', () => {
  it('未知角色一律拒绝', () => {
    for (const type of RESOURCE_TYPES) {
      expect(authorize(index, { role: 'nobody', type, name: 'x' }, registry)).toEqual({
        allowed: false,
        reason: 'unknown_role',
        code: 'role_unknown',
      });
    }
  });

  it('未知资源类型一律拒绝', () => {
    for (const type of ['sql', 'write', 'admin', '']) {
      expect(authorize(index, { role: 'ops', type, name: 'topSales7d' }, registry)).toEqual({
        allowed: false,
        reason: 'unknown_type',
        code: 'type_unknown',
      });
    }
  });

  it('未知查询、动作、表与越权可区分', () => {
    expect(authorizeQuery(index, 'ops', 'dropSalesTable', registry)).toEqual({
      allowed: false,
      reason: 'unknown_query',
      code: 'query_unknown',
    });
    expect(authorizeQuery(index, 'ops', 'taskList', registry)).toEqual({
      allowed: false,
      reason: 'not_allowed',
      code: 'query_denied',
    });
    expect(authorizeAction(index, 'secretary', 'deleteTask', registry)).toEqual({
      allowed: false,
      reason: 'unknown_action',
      code: 'action_unknown',
    });
    expect(authorizeAction(index, 'secretary', 'refund', registry)).toEqual({
      allowed: false,
      reason: 'unknown_action',
      code: 'action_unknown',
    });
    expect(authorizeTable(index, 'docs', 'dropTable', registry)).toEqual({
      allowed: false,
      reason: 'unknown_table',
      code: 'table_unknown',
    });
    expect(authorizeTable(index, 'docs', 'salesStats', registry)).toEqual({
      allowed: false,
      reason: 'not_allowed',
      code: 'table_denied',
    });
  });

  it('空名字与空白角色按未知处理；首尾空格会被裁剪', () => {
    expect(authorizeQuery(index, 'ops', '', registry).reason).toBe('unknown_query');
    expect(authorizeQuery(index, 'ops', '   ', registry).reason).toBe('unknown_query');
    expect(authorizeQuery(index, '  ops  ', ' topSales7d ', registry)).toMatchObject({
      allowed: true,
    });
  });

  it('未传登记表时，不在允许清单里的资源仍拒绝（不靠调用方自报权限）', () => {
    const forged = {
      role: 'ops',
      type: 'query',
      name: 'taskList',
      allowed: true,
    } as { role: unknown; type: unknown; name: unknown };
    expect(authorize(index, forged)).toEqual({
      allowed: false,
      reason: 'not_allowed',
      code: 'query_denied',
    });
  });

  it('登记表是权威：允许清单里但登记表没有的查询也拒绝', () => {
    expect(authorizeQuery(index, 'ops', 'topSales7d', { queries: ['shopDailyRange'] })).toEqual({
      allowed: false,
      reason: 'unknown_query',
      code: 'query_unknown',
    });
  });

  it('isRegistered 与 registeredNames 汇总全部角色', () => {
    expect(isRegistered(index, 'query', 'taskList')).toBe(true);
    expect(isRegistered(index, 'query', 'dropSalesTable')).toBe(false);
    expect(registeredNames(index, 'action')).toEqual(['completeTask', 'createTask', 'queryTask']);
    expect(registeredNames(index, 'table')).toContain('knowledgeBase');
    expect(registeredNames(index, 'table')).toContain('tasks');
  });
});
