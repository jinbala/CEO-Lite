/** 从工作表名读销量统计的窗口起止日期（F2-12）。 */

import { addDays, isValidDateString } from '../../core/time.js';

const FULL_DATE_PATTERN = /(\d{4})-(\d{2})-(\d{2})/g;
const PARTIAL_TAIL_PATTERN = /^-(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/;

/** 销量统计一份文件是 7 天合计（F2-12）。 */
const SALES_WINDOW_DAYS = 7;

export interface SheetWindow {
  start: string;
  end: string;
}

/**
 * 工作表名形如 `xiaoliangtongji_2026-12-03-2026-12-09`。
 * Excel 工作表名最多 31 个字符，真实导出会把结束日期截断成
 * `xiaoliangtongji_2026-12-03-2026`；这时按 F2-12 的 7 天窗口由起始日推算，
 * 并用截断后的年/月/日校验推算结果，校验不过就当作读不出窗口。
 */
export function parseWindowFromSheetName(sheetName: string): SheetWindow | null {
  const dates: string[] = [];
  let lastEnd = 0;
  for (const match of sheetName.matchAll(FULL_DATE_PATTERN)) {
    const value = `${match[1]}-${match[2]}-${match[3]}`;
    if (isValidDateString(value)) {
      dates.push(value);
    }
    lastEnd = (match.index ?? 0) + match[0].length;
  }

  const start = dates[0];
  if (start === undefined) {
    return null;
  }

  const second = dates[1];
  if (second !== undefined) {
    return second < start ? null : { start, end: second };
  }

  const tail = sheetName.slice(lastEnd);
  const partial = PARTIAL_TAIL_PATTERN.exec(tail);
  if (partial === null) {
    return null;
  }
  const inferredEnd = addDays(start, SALES_WINDOW_DAYS - 1);
  if (partial[1] !== inferredEnd.slice(0, 4)) {
    return null;
  }
  if (partial[2] !== undefined && partial[2] !== inferredEnd.slice(5, 7)) {
    return null;
  }
  if (partial[3] !== undefined && partial[3] !== inferredEnd.slice(8, 10)) {
    return null;
  }
  return { start, end: inferredEnd };
}
