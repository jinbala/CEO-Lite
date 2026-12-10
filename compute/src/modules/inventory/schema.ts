/** 库存列映射只从 config/file-schemas.json 读取（E-06/E-07）。 */
import { type FileTypeSpec, getConfig } from '../../core/config.js';

export interface InventorySchema {
  /** 表头列名 → 字段名。 */
  headerToField: Map<string, string>;
  /** 缺一列就整份拒绝的字段：requiredFields ∪ dataCompletenessFields（F2-13）。 */
  requiredColumnFields: string[];
  /** 值为 "--"/空时只让 SKC 变“数据不全”的字段（F2-13）。 */
  completenessFields: string[];
  /** 整数列即数量字段：出现负数整份拒绝（F2-13）。 */
  quantityFields: string[];
}

const INVENTORY_TYPE_ID = 'inventory';

let cached: InventorySchema | undefined;

export function loadInventorySchema(): InventorySchema {
  cached ??= buildSchema(findSpec());
  return cached;
}

export function resetInventorySchemaCache(): void {
  cached = undefined;
}

function findSpec(): FileTypeSpec {
  const spec = getConfig().fileSchemas.types.find((item) => item.id === INVENTORY_TYPE_ID);
  if (spec === undefined) {
    throw new Error('config/file-schemas.json 缺少 inventory 文件类型');
  }
  return spec;
}

function buildSchema(spec: FileTypeSpec): InventorySchema {
  const headerToField = new Map<string, string>();
  const integerFields: string[] = [];
  for (const [header, column] of Object.entries(spec.columns)) {
    headerToField.set(header.trim(), column.field);
    if (column.type === 'integer') {
      integerFields.push(column.field);
    }
  }
  const completenessFields = [...(spec.dataCompletenessFields ?? [])];
  return {
    headerToField,
    requiredColumnFields: [...new Set([...spec.requiredFields, ...completenessFields])],
    completenessFields,
    quantityFields: integerFields,
  };
}
