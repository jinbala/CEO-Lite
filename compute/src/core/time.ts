/** 时间工具：所有业务日期按北京时间（G-01、C-11）。日期字符串统一 YYYY-MM-DD。 */

export const SHANGHAI_TZ = 'Asia/Shanghai';

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDateString(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** 北京时间下的“今天”。 */
export function todayInShanghai(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: SHANGHAI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** 北京时间下的小时与分钟。 */
export function shanghaiTimeParts(now: Date = new Date()): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: SHANGHAI_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
  return { hour, minute };
}

export function isFutureDate(value: string, now: Date = new Date()): boolean {
  return value > todayInShanghai(now);
}

export function toUtcDate(value: string): Date {
  if (!isValidDateString(value)) {
    throw new Error(`invalid date: ${value}`);
  }
  return new Date(`${value}T00:00:00.000Z`);
}

export function addDays(value: string, days: number): string {
  const date = toUtcDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** 0=周日 … 6=周六。 */
export function weekday(value: string): number {
  return toUtcDate(value).getUTCDay();
}

export function diffDays(later: string, earlier: string): number {
  return Math.round((toUtcDate(later).getTime() - toUtcDate(earlier).getTime()) / 86_400_000);
}

export function dateRange(start: string, end: string): string[] {
  const days = diffDays(end, start);
  if (days < 0) {
    return [];
  }
  const out: string[] = [];
  for (let index = 0; index <= days; index += 1) {
    out.push(addDays(start, index));
  }
  return out;
}

/** 所在自然周（周一到周日，北京时间）。 */
export function weekRange(value: string): { start: string; end: string } {
  const day = weekday(value);
  const offsetToMonday = (day + 6) % 7;
  const start = addDays(value, -offsetToMonday);
  return { start, end: addDays(start, 6) };
}

export function previousWeekRange(value: string): { start: string; end: string } {
  const current = weekRange(value);
  return { start: addDays(current.start, -7), end: addDays(current.end, -7) };
}

/** "18:00" → 分钟数。 */
export function parseClock(value: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    throw new Error(`invalid clock: ${value}`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    throw new Error(`invalid clock: ${value}`);
  }
  return hour * 60 + minute;
}
