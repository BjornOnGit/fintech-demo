import { describe, expect, it } from 'vitest';
import { formatNaira } from '../src/money';

describe('formatNaira', () => {
  it.each([
    [0, 'N0.00'],
    [5, 'N0.05'],
    [99, 'N0.99'],
    [100, 'N1.00'],
    [150, 'N1.50'],
    [250000, 'N2,500.00'],
    [99999999, 'N999,999.99'],
    [100000000, 'N1,000,000.00'],
    [123456789, 'N1,234,567.89'],
  ])('formats %s kobo as %s', (kobo, expected) => {
    expect(formatNaira(kobo)).toBe(expected);
  });

  it('stays exact at the largest whole number a JavaScript number can hold', () => {
    expect(formatNaira(Number.MAX_SAFE_INTEGER)).toBe('N90,071,992,547,409.91');
  });

  it.each([
    ['negative', -1],
    ['a fraction', 150.5],
    ['not a number', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['too large to be exact', Number.MAX_SAFE_INTEGER + 1],
    ['a string', '100' as unknown as number],
  ])('rejects an amount that is %s', (_name, kobo) => {
    expect(() => formatNaira(kobo)).toThrow(RangeError);
  });
});