/** 角色权限矩阵（F7-02 ~ F7-04、F7-09、EP-F7-05、INV-14）。
 * 允许清单只来自 config/roles.yaml；不信任调用方传来的权限，未知的一律拒绝。
 * 纯函数，不读文件、不访问网络，便于角色 × 表 × 操作全矩阵测试。
 */

/** 角色注册表（config/roles.yaml）的一项；结构上兼容 core/config.ts 的 RoleSpec（E-13）。 */
export interface RoleSpec {
  id: string;
  name: string;
  app: string;
  promptTemplate: string;
  readableTables: readonly string[];
  allowedActions: readonly string[];
  allowedQueries: readonly string[];
}

export const RESOURCE_TYPES = ['query', 'action', 'table'] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** 拒绝原因的细分（reason）与对外返回的稳定编码（code）；两个字段都返回，调用方都能用。 */
export type AuthorizeReason =
  | 'ok'
  | 'unknown_role'
  | 'unknown_type'
  | 'unknown_query'
  | 'unknown_action'
  | 'unknown_table'
  | 'not_allowed';

export type AuthorizeCode =
  | 'allowed'
  | 'role_unknown'
  | 'type_unknown'
  | 'query_unknown'
  | 'query_denied'
  | 'action_unknown'
  | 'action_denied'
  | 'table_unknown'
  | 'table_denied';

export interface AuthorizeResult {
  allowed: boolean;
  reason: AuthorizeReason;
  code: AuthorizeCode;
}

export interface RolePermission {
  id: string;
  name: string;
  app: string;
  promptTemplate: string;
  queries: ReadonlySet<string>;
  actions: ReadonlySet<string>;
  tables: ReadonlySet<string>;
}

export type RoleIndex = ReadonlyMap<string, RolePermission>;

/** 配置里能读的“非多维表格”资源名：知识库与文档（F7-04、F8）。 */
export const DOC_TABLE = 'knowledgeBase';
/** 任务不是多维表格，由 M-05 提供；秘书助理的 operableTables 里登记（F7-03）。 */
export const TASK_TABLE = 'tasks';

/** 角色注册表 → 权限索引；角色编号重复直接报错，避免静默覆盖（E-13）。 */
export function buildRoleIndex(roles: readonly RoleSpec[]): RoleIndex {
  const index = new Map<string, RolePermission>();
  for (const role of roles) {
    if (index.has(role.id)) {
      throw new Error(`roles.yaml 里角色编号重复：${role.id}`);
    }
    index.set(role.id, {
      id: role.id,
      name: role.name,
      app: role.app,
      promptTemplate: role.promptTemplate,
      queries: new Set(role.allowedQueries),
      actions: new Set(role.allowedActions),
      tables: new Set(role.readableTables),
    });
  }
  return index;
}

function isResourceType(value: unknown): value is ResourceType {
  return value === 'query' || value === 'action' || value === 'table';
}

function allowedSet(role: RolePermission, type: ResourceType): ReadonlySet<string> {
  if (type === 'query') {
    return role.queries;
  }
  if (type === 'action') {
    return role.actions;
  }
  return role.tables;
}

/**
 * 角色在某个资源类型上「可操作」的资源：表 = 可读表 + 允许动作隐含的表（任务）；
 * 查询与动作就是各自的允许清单。
 */
export function operableSet(role: RolePermission, type: ResourceType): ReadonlySet<string> {
  if (type !== 'table') {
    return allowedSet(role, type);
  }
  const set = new Set(role.tables);
  for (const action of role.actions) {
    if (action.toLowerCase().includes(TASK_TABLE) || action.toLowerCase().includes('task')) {
      set.add(TASK_TABLE);
    }
  }
  return set;
}

/**
 * 判定角色能否使用某个查询 / 执行某个动作 / 读某张表。
 * 未知角色、未知资源类型、不在允许清单里的资源一律拒绝（INV-14）。
 * @param registry 全部登记过的资源名（可选）：给了才能区分“库里有但该角色无权”与“根本不存在”。
 */
export function authorize(
  index: RoleIndex,
  request: { role: unknown; type: unknown; name: unknown },
  registry?: {
    queries?: readonly string[];
    actions?: readonly string[];
    tables?: readonly string[];
  },
): AuthorizeResult {
  const roleId = typeof request.role === 'string' ? request.role.trim() : '';
  const role = index.get(roleId);
  if (role === undefined) {
    return { allowed: false, reason: 'unknown_role', code: 'role_unknown' };
  }
  if (!isResourceType(request.type)) {
    return { allowed: false, reason: 'unknown_type', code: 'type_unknown' };
  }
  const type = request.type;
  const name = typeof request.name === 'string' ? request.name.trim() : '';
  if (name.length === 0) {
    return deniedFor(type, false);
  }
  const registered =
    registry === undefined
      ? undefined
      : (registry[type === 'query' ? 'queries' : type === 'action' ? 'actions' : 'tables'] ?? []);
  const known = registered === undefined || registered.includes(name);
  if (!operableSet(role, type).has(name)) {
    return deniedFor(type, known);
  }
  if (!known) {
    // 允许清单里有、但登记表里没有：登记表是权威，照样按未知处理。
    return deniedFor(type, false);
  }
  return { allowed: true, reason: 'ok', code: 'allowed' };
}

function deniedFor(type: ResourceType, known: boolean): AuthorizeResult {
  if (type === 'query') {
    return known
      ? { allowed: false, reason: 'not_allowed', code: 'query_denied' }
      : { allowed: false, reason: 'unknown_query', code: 'query_unknown' };
  }
  if (type === 'action') {
    return known
      ? { allowed: false, reason: 'not_allowed', code: 'action_denied' }
      : { allowed: false, reason: 'unknown_action', code: 'action_unknown' };
  }
  return known
    ? { allowed: false, reason: 'not_allowed', code: 'table_denied' }
    : { allowed: false, reason: 'unknown_table', code: 'table_unknown' };
}

/** 资源名是否在任意角色的可操作清单里登记过。 */
export function isRegistered(index: RoleIndex, type: ResourceType, name: string): boolean {
  for (const role of index.values()) {
    if (operableSet(role, type).has(name)) {
      return true;
    }
  }
  return false;
}

/** 全部角色可操作的资源名（按类型合并），矩阵测试与 /roles/config 说明用。 */
export function registeredNames(index: RoleIndex, type: ResourceType): string[] {
  const names = new Set<string>();
  for (const role of index.values()) {
    for (const name of operableSet(role, type)) {
      names.add(name);
    }
  }
  return [...names].sort();
}

/** 登记表：把索引里出现过的资源名整理成 registry 参数（供 authorize 区分未知与越权）。 */
export function registryFrom(
  queries: readonly string[],
  actions: readonly string[],
  tables: readonly string[],
): { queries: string[]; actions: string[]; tables: string[] } {
  return {
    queries: [...new Set(queries)].sort(),
    actions: [...new Set(actions)].sort(),
    tables: [...new Set(tables)].sort(),
  };
}

/** 权限矩阵：角色 × 类型 × 全部登记资源，值为是否允许。新增角色自动包含（EP-F7-05）。 */
export function permissionMatrix(
  index: RoleIndex,
  registry?: {
    queries?: readonly string[];
    actions?: readonly string[];
    tables?: readonly string[];
  },
): Array<{ role: string; type: ResourceType; name: string; allowed: boolean }> {
  const rows: Array<{ role: string; type: ResourceType; name: string; allowed: boolean }> = [];
  for (const role of index.values()) {
    for (const type of RESOURCE_TYPES) {
      const names =
        registry === undefined
          ? registeredNames(index, type)
          : [
              ...(registry[
                type === 'query' ? 'queries' : type === 'action' ? 'actions' : 'tables'
              ] ?? []),
            ];
      for (const name of names) {
        rows.push({ role: role.id, type, name, allowed: operableSet(role, type).has(name) });
      }
    }
  }
  return rows;
}

/** 查询入口判定（F7-07、F7-08）。 */
export function authorizeQuery(
  index: RoleIndex,
  role: string,
  query: string,
  registry?: { queries?: readonly string[] },
): AuthorizeResult {
  return authorize(index, { role, type: 'query', name: query }, registry);
}

/** 动作入口判定（F7-09）：不在允许动作清单里必须拒绝。 */
export function authorizeAction(
  index: RoleIndex,
  role: string,
  action: string,
  registry?: { actions?: readonly string[] },
): AuthorizeResult {
  return authorize(index, { role, type: 'action', name: action }, registry);
}

/** 表格读写入口判定（EP-F7-05）。 */
export function authorizeTable(
  index: RoleIndex,
  role: string,
  table: string,
  registry?: { tables?: readonly string[] },
): AuthorizeResult {
  return authorize(index, { role, type: 'table', name: table }, registry);
}
