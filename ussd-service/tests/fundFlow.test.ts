import { describe, expect, it } from 'vitest';
import { fundFlow } from '../src/menu/fundFlow';
import { formatNaira } from '../src/money';

const ASK = 'CON Enter amount to invest';
const INVALID = 'CON Invalid amount. Enter amount to invest';

function confirmPrompt(kobo: number): string {
  return `CON Invest ${formatNaira(kobo)} in the money market fund?\n1. Yes\n2. No`;
}

describe('fundFlow', () => {
  describe('the amount prompt', () => {
    it('asks for the amount when the customer picks "3"', () => {
      expect(fundFlow('3')).toBe(ASK);
    });
  });

  describe('valid amounts (whole naira, shown back as kobo)', () => {
    it.each([
      ['1', 100],
      ['500', 50000],
      ['1000', 100000],
      ['250000', 25000000],
      ['90071992547409', 9007199254740900], // the largest amount that is exact in kobo
    ])('shows the confirm prompt for %s naira', (naira, kobo) => {
      expect(fundFlow(`3*${naira}`)).toBe(confirmPrompt(kobo));
    });
  });

  describe('invalid amounts', () => {
    it.each([
      ['zero', '0'],
      ['negative', '-5'],
      ['with a plus sign', '+5'],
      ['a decimal', '1.5'],
      ['with a comma', '1,000'],
      ['letters', 'abc'],
      ['exponent notation', '1e3'],
      ['a leading zero', '007'],
      ['empty', ''],
      ['a space', ' '],
      ['non-ASCII digits', '१०००'],
      ['too large to be exact in kobo', '90071992547410'],
    ])('asks again for an amount that is %s', (_name, entry) => {
      expect(fundFlow(`3*${entry}`)).toBe(INVALID);
    });
  });

  describe('the telco keeps every entry, even rejected ones', () => {
    it('takes the first valid amount', () => {
      expect(fundFlow('3*abc*1000')).toBe(confirmPrompt(100000));
      expect(fundFlow('3*0*-1*500')).toBe(confirmPrompt(50000));
    });

    it('keeps asking while no entry is valid', () => {
      expect(fundFlow('3*abc*0*1.5')).toBe(INVALID);
    });

    it('ignores an invalid answer and asks the question again', () => {
      expect(fundFlow('3*1000*xyz')).toBe(confirmPrompt(100000));
      expect(fundFlow('3*1000*5')).toBe(confirmPrompt(100000));
    });

    it('takes the first "1" or "2" as the answer', () => {
      expect(fundFlow('3*1000*xx*2')).toBe('END Purchase cancelled');
      expect(fundFlow('3*1000*2*1')).toBe('END Purchase cancelled');
      expect(fundFlow('3*1000*xx*1')).toBeNull();
    });
  });

  describe('the answer', () => {
    it('cancels on "2"', () => {
      expect(fundFlow('3*1000*2')).toBe('END Purchase cancelled');
    });

    it('returns null on "1", which is the confirmation step (a later task)', () => {
      expect(fundFlow('3*1000*1')).toBeNull();
    });
  });

  describe('text that is not a fund purchase', () => {
    it.each(['', '1', '2', '4', '33', '3a', '2*08031234567*1000*1', '13*1000'])('returns null for "%s"', (text) => {
      expect(fundFlow(text)).toBeNull();
    });
  });
});