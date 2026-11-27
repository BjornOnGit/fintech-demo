import { describe, expect, it } from 'vitest';
import { GATEWAY_STATUSES, canTransition, type GatewayStatus } from '../src/core/status';

const cases: Array<[GatewayStatus, GatewayStatus, boolean]> = [
  ['pending', 'pending', false],
  ['pending', 'success', true],
  ['pending', 'failed', true],
  ['success', 'pending', false],
  ['success', 'success', false],
  ['success', 'failed', false],
  ['failed', 'pending', false],
  ['failed', 'success', false],
  ['failed', 'failed', false],
];

describe('GATEWAY_STATUSES', () => {
  it('lists the three normalised statuses', () => {
    expect([...GATEWAY_STATUSES]).toEqual(['pending', 'success', 'failed']);
  });
});

describe('canTransition', () => {
  it('covers every pair of statuses exactly once', () => {
    const expected = GATEWAY_STATUSES.flatMap((from) => GATEWAY_STATUSES.map((to) => `${from}>${to}`)).sort();
    const covered = cases.map(([from, to]) => `${from}>${to}`).sort();

    expect(covered).toEqual(expected);
  });

  it.each(cases)('%s -> %s is %s', (from, to, allowed) => {
    expect(canTransition(from, to)).toBe(allowed);
  });
});