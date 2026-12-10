import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseExportDate, shouldOverwrite } from '../../compute/src/modules/import/index.js';

const dateArb = fc
  .date({
    min: new Date('2000-01-01T00:00:00.000Z'),
    max: new Date('2099-12-31T00:00:00.000Z'),
    noInvalidDate: true,
  })
  .map((date) => date.toISOString().slice(0, 10));

const optionalDate = fc.option(dateArb, { nil: null });

describe('shouldOverwrite', () => {
  it('is reflexive', () => {
    fc.assert(fc.property(optionalDate, (date) => shouldOverwrite(date, date)));
  });

  it('is transitive', () => {
    fc.assert(
      fc.property(optionalDate, optionalDate, optionalDate, (a, b, c) => {
        if (shouldOverwrite(a, b) && shouldOverwrite(b, c)) {
          return shouldOverwrite(a, c);
        }
        return true;
      }),
    );
  });
});

describe('parseExportDate', () => {
  it('round-trips valid file names', () => {
    fc.assert(
      fc.property(dateArb, fc.constantFrom('', '_100510_part-1'), (date, suffix) => {
        const compact = date.replaceAll('-', '');
        expect(parseExportDate(`销量统计_${compact}${suffix}.xlsx`)).toBe(date);
      }),
    );
  });
});
