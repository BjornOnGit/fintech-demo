import { describe, expect, it } from 'vitest';
import { normalizePhone } from '../src/phone';

describe('normalizePhone', () => {
  it.each([
    ['08031234567', '08031234567'],
    ['+2348031234567', '08031234567'],
    ['2348031234567', '08031234567'],
    ['+234 803 123 4567', '08031234567'],
    ['0803-123-4567', '08031234567'],
    ['  +2348031234567  ', '08031234567'],
  ])('turns %s into the local format %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each([
    ['a foreign number', '+1 202 555 0100', '+12025550100'],
    ['a number that is too short', '+23480312345', '+23480312345'],
    ['a number that is too long', '+23480312345678', '+23480312345678'],
    ['an empty string', '', ''],
  ])('only tidies %s', (_name, input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });
});