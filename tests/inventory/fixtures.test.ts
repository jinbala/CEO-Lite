import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  INVENTORY_FIELDS,
  INVENTORY_HEADERS,
  makeInventoryXlsx,
  makeZip,
  readZip,
} from './fixtures.js';

describe('inventory fixtures', () => {
  it('列名与字段一一对应（38 列）', () => {
    expect(INVENTORY_HEADERS).toHaveLength(38);
    expect(INVENTORY_FIELDS).toHaveLength(INVENTORY_HEADERS.length);
  });

  it('makeZip 生成可被 yauzl 读取的 ZIP（中文文件名）', async () => {
    const zip = makeZip([
      { name: '库存全量_20261210_100510_part-1.xlsx', data: Buffer.from('hello') },
    ]);
    const entries = await readZip(zip);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.name).toBe('库存全量_20261210_100510_part-1.xlsx');
    expect(entries[0]?.data.toString('utf8')).toBe('hello');
  });

  it('makeInventoryXlsx 把 SKU ID 写成文本，前导零保留', async () => {
    const buffer = await makeInventoryXlsx([{ skuId: '000123', skc: 'A' }]);
    const workbook = new ExcelJS.Workbook();
    // exceljs 的 load 声明使用 Node 旧版 Buffer 类型，和 @types/node 24 的 Buffer<ArrayBuffer> 不兼容。
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.worksheets[0];
    expect(sheet?.getRow(2).getCell(6).text).toBe('000123');
    expect(sheet?.getRow(1).getCell(6).text).toBe('SKU ID');
  });
});
