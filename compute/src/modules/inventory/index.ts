/** 全量库存模块入口（F2-13 ~ F2-18、EP-F2-05/06）。 */
export {
  addRestockFocusReason,
  comparePartNames,
  getLastInventoryParseStats,
  type InventoryParseOptions,
  parseInventoryBuffers,
  parseInventoryZip,
  RESTOCK_FOCUS_REASON,
} from './parse.js';
export type {
  FocusSkuRow,
  InventoryParseResult,
  InventoryParseStats,
  InventorySkuRow,
  SkcAggregate,
  SkcAggregateMatchesSnapshot,
} from './types.js';
