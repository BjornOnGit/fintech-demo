import { describe, expect, it } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';
import { ProviderRouter } from '../src/core/router';

describe('ProviderRouter.get', () => {
  it('returns the provider with that name, whichever one is primary', () => {
    const mockPayA = new MockPayA();
    const mockPayB = new MockPayB();
    const router = new ProviderRouter([mockPayA, mockPayB], 'mockpaya');

    expect(router.get('mockpaya')).toBe(mockPayA);
    expect(router.get('mockpayb')).toBe(mockPayB);
  });

  it('still returns a provider that is currently unhealthy', () => {
    const mockPayA = new MockPayA();
    const router = new ProviderRouter([mockPayA, new MockPayB()], 'mockpaya');

    for (let i = 0; i < 3; i += 1) {
      router.recordFailure('mockpaya');
    }

    expect(router.get('mockpaya')).toBe(mockPayA);
  });

  it('throws for a name it does not have', () => {
    const router = new ProviderRouter([new MockPayA()], 'mockpaya');

    expect(() => router.get('nope')).toThrow('Unknown provider "nope"');
  });
});