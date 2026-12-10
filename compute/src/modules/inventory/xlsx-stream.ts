/** XLSX 逐行读取：exceljs 流式解析，调用方一次只持有一行（F2-16、EP-F2-05）。 */
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';

export interface SheetRow {
  /** 0 起的表序号；换表要重新读表头。 */
  sheetIndex: number;
  /** 1 起的 Excel 行号，用于报错定位。 */
  rowNumber: number;
  /** 与 exceljs 一致：下标 1 是 A 列，0 位为空。 */
  values: unknown[];
}

export interface SheetRowScan {
  sheets: number;
  rows: number;
}

export async function forEachSheetRow(
  buffer: Buffer,
  onRow: (row: SheetRow) => void,
): Promise<SheetRowScan> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
    worksheets: 'emit',
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'ignore',
  });
  let sheetIndex = -1;
  let rows = 0;
  for await (const worksheet of reader) {
    sheetIndex += 1;
    for await (const row of worksheet) {
      rows += 1;
      const values = Array.isArray(row.values) ? (row.values as unknown[]) : [];
      onRow({ sheetIndex, rowNumber: row.number, values });
    }
  }
  return { sheets: sheetIndex + 1, rows };
}
