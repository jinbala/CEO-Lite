/** 补货计算入口（F3-02 ~ F3-13、EP-F3-01）：纯函数，不碰网络和表。 */
import { diffDays } from '../../core/time.js';
import type {
  IncompleteSkc,
  ProductMasterEntry,
  RestockItem,
  RestockParams,
  RestockResult,
  SkcSnapshot,
} from '../../core/types.js';
import { evaluateSkc } from './evaluate.js';
import { compareText, orderForMessage, sortRestockItems } from './order.js';

function indexMaster(master: ProductMasterEntry[]): Map<string, ProductMasterEntry> {
  const bySkc = new Map<string, ProductMasterEntry>();
  for (const entry of master) {
    if (!bySkc.has(entry.skc)) {
      bySkc.set(entry.skc, entry);
    }
  }
  return bySkc;
}

/** 数据不全的字段清单（F3-13、INV-10）；数据完整时返回 null。 */
function missingFieldsOf(stock: SkcSnapshot): string[] | null {
  const missing = new Set(stock.missingFields);
  if (stock.sales7d === null) {
    missing.add('sales7d');
  }
  if (stock.dataComplete && missing.size === 0) {
    return null;
  }
  return [...missing].sort(compareText);
}

export function calculateRestock(input: {
  snapshotDate: string;
  today: string;
  items: SkcSnapshot[];
  master: ProductMasterEntry[];
  params: RestockParams;
  paramVersion?: string;
}): RestockResult {
  const { snapshotDate, today, items, master, params } = input;
  // 日期非法时 toUtcDate 直接抛错，避免拿不准新鲜度还算补货。
  const ageDays = diffDays(today, snapshotDate);
  if (ageDays > params.staleStockDays) {
    // INV-09：过期只输出过期判定，不带任何条目（F3-03）。
    return { expired: true, snapshotDate, items: [], incomplete: [], allItems: [] };
  }

  const masterBySkc = indexMaster(master);
  const seen = new Set<string>();
  const incomplete: IncompleteSkc[] = [];
  const collected: RestockItem[] = [];

  for (const stock of items) {
    // 同一 SKC 只出现一次（F3-16、INV-08），重复行以第一条为准。
    if (seen.has(stock.skc)) {
      continue;
    }
    seen.add(stock.skc);

    const missing = missingFieldsOf(stock);
    if (missing !== null) {
      incomplete.push({
        skc: stock.skc,
        productName: stock.productName ?? '',
        missingFields: missing,
      });
      continue;
    }

    const entry = masterBySkc.get(stock.skc) ?? null;
    if (entry?.stopRestock === true) {
      continue;
    }

    const item = evaluateSkc({ stock, master: entry, params });
    if (item !== null) {
      collected.push(item);
    }
  }

  const allItems = sortRestockItems(collected);
  return {
    expired: false,
    snapshotDate,
    items: orderForMessage(allItems, params.maxMessageItems),
    incomplete: incomplete.sort((left, right) => compareText(left.skc, right.skc)),
    allItems,
  };
}
