import { beforeEach, describe, expect, it } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';
import { loadConfig } from '../src/config';
import { ProviderRouter } from '../src/core/router';

const baseEnv = {
  PORT: '3002',
  DATABASE_URL: 'postgres://postgres:secret@localhost:5432/gateway',
  WALLET_URL: 'http://localhost:8000',
  SERVICE_TOKEN: 'service-token',
  WEBHOOK_SECRET: 'webhook-secret',
};

describe('ProviderRouter', () => {
  describe('select', () => {
    it('returns the configured primary provider', () => {
      const mockPayA = new MockPayA();
      const mockPayB = new MockPayB();

      expect(new ProviderRouter([mockPayA, mockPayB], 'mockpaya').select()).toBe(mockPayA);
      expect(new ProviderRouter([mockPayA, mockPayB], 'mockpayb').select()).toBe(mockPayB);
    });

    it('does not depend on the order the providers are listed in', () => {
      const mockPayA = new MockPayA();
      const mockPayB = new MockPayB();

      expect(new ProviderRouter([mockPayB, mockPayA], 'mockpaya').select()).toBe(mockPayA);
    });

    it('follows PRIMARY_PROVIDER from the config', () => {
      const mockPayA = new MockPayA();
      const mockPayB = new MockPayB();
      const select = (env: Record<string, string>) =>
        new ProviderRouter([mockPayA, mockPayB], loadConfig({ ...baseEnv, ...env }).primaryProvider).select();

      expect(select({})).toBe(mockPayA);
      expect(select({ PRIMARY_PROVIDER: 'mockpayb' })).toBe(mockPayB);
    });
  });

  it('refuses a primary provider that is not one of the providers', () => {
    expect(() => new ProviderRouter([new MockPayA(), new MockPayB()], 'nope')).toThrow(
      'Primary provider "nope" is not one of: mockpaya, mockpayb',
    );
  });

  describe('failover', () => {
    const COOLDOWN_MS = 1000;
    let time: number;
    let mockPayA: MockPayA;
    let mockPayB: MockPayB;
    let router: ProviderRouter;

    const fail = (name: string, times: number) => {
      for (let i = 0; i < times; i += 1) {
        router.recordFailure(name);
      }
    };

    beforeEach(() => {
      time = 10_000;
      mockPayA = new MockPayA();
      mockPayB = new MockPayB();
      router = new ProviderRouter([mockPayA, mockPayB], 'mockpaya', { cooldownMs: COOLDOWN_MS, now: () => time });
    });

    it('stays on the primary provider after two failures', () => {
      fail('mockpaya', 2);

      expect(router.select()).toBe(mockPayA);
    });

    it('uses the other provider after three consecutive failures', () => {
      fail('mockpaya', 3);

      expect(router.select()).toBe(mockPayB);
    });

    it('only counts consecutive failures', () => {
      fail('mockpaya', 2);
      router.recordSuccess('mockpaya');
      fail('mockpaya', 2);

      expect(router.select()).toBe(mockPayA);
    });

    it('goes back to the primary provider once the cooldown has passed', () => {
      fail('mockpaya', 3);

      time += COOLDOWN_MS - 1;
      expect(router.select()).toBe(mockPayB);

      time += 1;
      expect(router.select()).toBe(mockPayA);
    });

    it('marks a recovered provider unhealthy again after a single failure', () => {
      fail('mockpaya', 3);
      time += COOLDOWN_MS;
      expect(router.select()).toBe(mockPayA);

      router.recordFailure('mockpaya');

      expect(router.select()).toBe(mockPayB);
    });

    it('starts counting from zero again after a success', () => {
      fail('mockpaya', 3);
      time += COOLDOWN_MS;
      router.recordSuccess('mockpaya');

      fail('mockpaya', 2);

      expect(router.select()).toBe(mockPayA);
    });

    it('keeps using the primary provider while only the other one is unhealthy', () => {
      fail('mockpayb', 3);

      expect(router.select()).toBe(mockPayA);
    });

    it('throws when no provider is healthy', () => {
      fail('mockpaya', 3);
      fail('mockpayb', 3);

      expect(() => router.select()).toThrow('No healthy provider is available');
    });

    it('trips after three failures by default', () => {
      const defaults = new ProviderRouter([mockPayA, mockPayB], 'mockpaya');

      defaults.recordFailure('mockpaya');
      defaults.recordFailure('mockpaya');
      expect(defaults.select()).toBe(mockPayA);

      defaults.recordFailure('mockpaya');
      expect(defaults.select()).toBe(mockPayB);
    });

    it('throws when told about a provider it does not have', () => {
      expect(() => router.recordFailure('nope')).toThrow('Unknown provider "nope"');
      expect(() => router.recordSuccess('nope')).toThrow('Unknown provider "nope"');
    });
  });
});