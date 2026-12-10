/** 测试夹具：用 exceljs 生成 XLSX，用 Node zlib 自写最小 ZIP（项目未声明 yazl）。 */
import { deflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import yauzl from 'yauzl';

export const INVENTORY_HEADERS = [
  '产品名称',
  'SPU',
  'SKC',
  'SKC货号',
  '类目',
  'SKU ID',
  'SKU属性',
  'SKU货号',
  '商品SKU',
  '商品编码',
  '商品名称',
  '产品生命周期',
  '申报价格',
  '缺货数量',
  '平台建议备货量',
  '系统建议备货量',
  '1天销量',
  '7天销量',
  '30天销量',
  '可用',
  '暂不可用',
  '待发货',
  '待审核',
  '本地可用库存',
  '本地在途库存',
  '评分',
  '评论数',
  '加入站点时长',
  '店铺',
  '库存可售天数',
  '仓内库存可售天数',
  '图片URL',
  '已发货',
  '备货逻辑',
  '全部仓组',
  '7日加购数',
  '累计加购数',
  '备注',
];

export const INVENTORY_FIELDS = [
  'productName',
  'spu',
  'skc',
  'skcCode',
  'category',
  'skuId',
  'skuAttributes',
  'skuCode',
  'productSku',
  'productBarcode',
  'skuProductName',
  'lifecycle',
  'declaredPrice',
  'outOfStockQty',
  'platformSuggestedStock',
  'systemSuggestedStock',
  'sales1d',
  'sales7d',
  'sales30d',
  'available',
  'unavailable',
  'toBeShipped',
  'toBeReviewed',
  'localAvailable',
  'localInTransit',
  'rating',
  'reviewCount',
  'listedDays',
  'shop',
  'stockSellDays',
  'warehouseSellDays',
  'imageUrl',
  'shipped',
  'stockingLogic',
  'allWarehouses',
  'cart7d',
  'cartTotal',
  'remark',
];

const FIELD_DEFAULTS: Record<string, unknown> = {
  productName: '测试产品',
  spu: 'SPU-1',
  category: '类目',
  skuAttributes: '黑色',
  declaredPrice: 10,
  outOfStockQty: 0,
  platformSuggestedStock: 0,
  systemSuggestedStock: 0,
  sales1d: 0,
  sales7d: 0,
  sales30d: 0,
  available: 0,
  unavailable: 0,
  toBeShipped: 0,
  toBeReviewed: 0,
  localAvailable: '--',
  localInTransit: '--',
  rating: 4.8,
  reviewCount: 100,
  listedDays: 200,
  shop: 'shop-a',
  stockSellDays: 1,
  warehouseSellDays: 1,
  shipped: 0,
  stockingLogic: null,
  cart7d: 0,
  cartTotal: 0,
};

export type InventoryRowSpec = { skuId: string; skc: string } & Record<string, unknown>;

export function inventoryRows(headers: string[], specs: InventoryRowSpec[]): unknown[][] {
  return specs.map((spec) =>
    headers.map((header) => {
      const index = INVENTORY_HEADERS.indexOf(header);
      const field = index === -1 ? undefined : INVENTORY_FIELDS[index];
      if (field === undefined) {
        return null;
      }
      const value = spec[field];
      if (value !== undefined) {
        return value;
      }
      return FIELD_DEFAULTS[field] ?? null;
    }),
  );
}

export async function makeSheet(headers: string[], rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('temu_inventory_product_');
  worksheet.addRow(headers);
  for (const row of rows) {
    worksheet.addRow(row);
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return reorderXlsx(Buffer.from(buffer));
}

/**
 * exceljs 的写入器把 xl/workbook.xml 放在 ZIP 最后，而它自己的流式读取器要求
 * workbook.xml 先于 sheet*.xml（否则 this.model 还是 undefined）。测试夹具因此重排条目；
 * 真实店小秘导出的文件顺序本来就正确（集成测试直接解析原文件）。
 */
async function reorderXlsx(buffer: Buffer): Promise<Buffer> {
  const entries = await readZip(buffer);
  const priority = (name: string): number => {
    switch (name) {
      case '[Content_Types].xml':
        return 0;
      case '_rels/.rels':
        return 1;
      case 'xl/workbook.xml':
        return 2;
      case 'xl/_rels/workbook.xml.rels':
        return 3;
      // 流式读取器按顺序解析共享字符串；工作表之前必须先读到 sharedStrings。
      case 'xl/sharedStrings.xml':
        return 4;
      default:
        return name.startsWith('xl/worksheets/') ? 5 : 6;
    }
  };
  const sorted = entries
    .map((entry, index) => ({ entry, index }))
    .sort(
      (left, right) =>
        priority(left.entry.name) - priority(right.entry.name) || left.index - right.index,
    )
    .map((item) => item.entry);
  return makeZip(sorted.map((entry) => ({ name: entry.name, data: entry.data })));
}

export async function makeInventoryXlsx(
  specs: InventoryRowSpec[],
  headers: string[] = INVENTORY_HEADERS,
): Promise<Buffer> {
  return makeSheet(headers, inventoryRows(headers, specs));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    const entry = CRC_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = entry ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 最小 ZIP：deflate 本地头 + 中央目录 + EOCD，文件名按 UTF-8（flag 0x800）写入。 */
export function makeZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const compressed = deflateRawSync(file.data);
    const crc = crc32(file.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, compressed);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(0, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(file.data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE(0, 38);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);

    offset += local.length + name.length + compressed.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuffer, end]);
}

export function readZip(buffer: Buffer): Promise<Array<{ name: string; data: Buffer }>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zipFile) => {
      if (error) {
        reject(error);
        return;
      }
      const entries: Array<{ name: string; data: Buffer }> = [];
      zipFile.on('entry', (entry: yauzl.Entry) => {
        zipFile.openReadStream(entry, (streamError, stream) => {
          if (streamError) {
            reject(streamError);
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => {
            entries.push({ name: entry.fileName, data: Buffer.concat(chunks) });
            zipFile.readEntry();
          });
          stream.on('error', reject);
        });
      });
      zipFile.on('end', () => resolve(entries));
      zipFile.on('error', reject);
      zipFile.readEntry();
    });
  });
}
