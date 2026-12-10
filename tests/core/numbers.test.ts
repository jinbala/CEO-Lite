import { describe, expect, it } from 'vitest';
import {
  ceilNonNegative,
  divideOrNull,
  isMissing,
  parseInteger,
  parseNumber,
  parseSkuId,
  parseText,
  round2,
} from '../../compute/src/core/numbers.js';

describe('numbers', () => {
  it('treats "--", empty and null as missing', () => {
    expect(isMissing('--')).toBe(true);
    expect(isMissing('')).toBe(true);
    expect(isMissing(null)).toBe(true);
    expect(isMissing(undefined)).toBe(true);
    expect(isMissing('0')).toBe(false);
    expect(isMissing(0)).toBe(false);
  });

  it('parses exported numeric strings', () => {
    expect(parseNumber('13.43')).toBe(13.43);
    expect(parseNumber('1,234.5')).toBe(1234.5);
    expect(parseNumber('35.91%')).toBe(35.91);
    expect(parseNumber('--')).toBeNull();
    expect(parseNumber('abc')).toBeNull();
    expect(parseNumber(Number.NaN)).toBeNull();
    expect(parseInteger('7.9')).toBe(7);
    expect(parseInteger('-3')).toBe(-3);
  });

  it('keeps SKU ID as text including leading zeros and long digits', () => {
    expect(parseSkuId('00123')).toBe('00123');
    expect(parseSkuId('24687638097')).toBe('24687638097');
    expect(parseSkuId('000000000000000000000001')).toBe('000000000000000000000001');
    expect(parseSkuId(24687638097)).toBe('24687638097');
    expect(parseSkuId('--')).toBeNull();
  });

  it('handles rich text cells', () => {
    expect(parseText({ text: ' abc ' })).toBe('abc');
    expect(parseText({ result: 12 })).toBe('12');
    expect(parseText({ unknown: 1 })).toBeNull();
  });

  it('computes rounding helpers without negative suggestions', () => {
    expect(ceilNonNegative(0.1)).toBe(1);
    expect(ceilNonNegative(0)).toBe(0);
    expect(ceilNonNegative(-5)).toBe(0);
    expect(round2(1.005)).toBe(1.01);
    expect(divideOrNull(10, 0)).toBeNull();
    expect(divideOrNull(10, 4)).toBe(2.5);
  });
});
