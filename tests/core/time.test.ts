import { describe, expect, it } from 'vitest';
import {
  addDays,
  dateRange,
  diffDays,
  isValidDateString,
  parseClock,
  previousWeekRange,
  shanghaiTimeParts,
  todayInShanghai,
  weekRange,
} from '../../compute/src/core/time.js';

describe('time', () => {
  it('validates date strings strictly', () => {
    expect(isValidDateString('2026-12-09')).toBe(true);
    expect(isValidDateString('2026-02-30')).toBe(false);
    expect(isValidDateString('2026-13-01')).toBe(false);
    expect(isValidDateString('20261209')).toBe(false);
  });

  it('uses Asia/Shanghai for today', () => {
    const now = new Date('2026-12-09T16:30:00.000Z');
    expect(todayInShanghai(now)).toBe('2026-12-10');
    expect(shanghaiTimeParts(now)).toEqual({ hour: 0, minute: 30 });
  });

  it('adds days and ranges across month boundaries', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(diffDays('2027-01-02', '2026-12-30')).toBe(3);
    expect(dateRange('2026-12-30', '2027-01-01')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ]);
    expect(dateRange('2026-12-31', '2026-12-30')).toEqual([]);
  });

  it('assigns every date to exactly one natural week', () => {
    // 2026-12-09 是周三
    expect(weekRange('2026-12-09')).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(weekRange('2026-12-07')).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(weekRange('2026-12-13')).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(previousWeekRange('2026-12-09')).toEqual({
      start: '2026-11-30',
      end: '2026-12-06',
    });
  });

  it('parses clock strings', () => {
    expect(parseClock('18:00')).toBe(1080);
    expect(parseClock('07:00')).toBe(420);
    expect(() => parseClock('24:00')).toThrow();
    expect(() => parseClock('1800')).toThrow();
  });
});
