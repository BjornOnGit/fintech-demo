import { beforeEach, describe, expect, it } from 'vitest';
import type { GatewayAdapter } from '../src/adapters/GatewayAdapter';
import { MockPayA, mapMockPayAState } from '../src/adapters/MockPayA';

const request = { reference: 'ref-1', amountMinor: 100000, currency: 'NGN' };

describe('MockPayA', () => {
  let adapter: MockPayA;

  beforeEach(() => {
    adapter = new MockPayA();
  });

  it('is named mockpaya and fits the adapter interface', () => {
    const asAdapter: GatewayAdapter = adapter;

    expect(asAdapter.name).toBe('mockpaya');
  });

  describe('charge', () => {
    it('maps the provider state INITIATED to a pending status', async () => {
      expect(await adapter.charge(request)).toEqual({ status: 'pending', providerStatus: 'INITIATED' });
    });

    it('gives the same answer when repeated with the same reference', async () => {
      expect(await adapter.charge(request)).toEqual(await adapter.charge(request));
    });

    it('reports the settled state when a charge is repeated after the provider settled it', async () => {
      await adapter.charge(request);
      adapter.setState('ref-1', 'SUCCESSFUL');

      expect(await adapter.charge(request)).toEqual({ status: 'success', providerStatus: 'SUCCESSFUL' });
      expect(await adapter.verify('ref-1')).toEqual({ status: 'success', providerStatus: 'SUCCESSFUL' });
    });
  });

  describe('verify', () => {
    it('reports a freshly charged reference as pending', async () => {
      await adapter.charge(request);

      expect(await adapter.verify('ref-1')).toEqual({ status: 'pending', providerStatus: 'INITIATED' });
    });

    it.each([
      ['SUCCESSFUL', 'success'],
      ['FAILED', 'failed'],
      ['PENDING', 'pending'],
    ])('maps the provider state %s to %s and keeps the raw state', async (state, status) => {
      await adapter.charge(request);
      adapter.setState('ref-1', state);

      expect(await adapter.verify('ref-1')).toEqual({ status, providerStatus: state });
    });

    it('throws when the provider reports a state it does not know', async () => {
      await adapter.charge(request);
      adapter.setState('ref-1', 'BOGUS');

      await expect(adapter.verify('ref-1')).rejects.toThrow('unknown state');
    });

    it('throws for a reference that was never charged', async () => {
      await expect(adapter.verify('never-charged')).rejects.toThrow('never-charged');
    });
  });

  describe('mapMockPayAState', () => {
    it.each([
      ['INITIATED', 'pending'],
      ['PENDING', 'pending'],
      ['SUCCESSFUL', 'success'],
      ['FAILED', 'failed'],
    ])('maps %s to %s', (state, status) => {
      expect(mapMockPayAState(state)).toBe(status);
    });

    it.each(['BOGUS', '', 'initiated', 'successful', 'toString'])('throws for the unknown state "%s"', (state) => {
      expect(() => mapMockPayAState(state)).toThrow('unknown state');
    });
  });

  describe('payouts', () => {
    it('are not supported', async () => {
      await expect(
        adapter.payout({ reference: 'ref-2', amountMinor: 50000, currency: 'NGN', destination: '0803' }),
      ).rejects.toThrow('not supported');
      await expect(adapter.payoutStatus('ref-2')).rejects.toThrow('not supported');
    });
  });
});