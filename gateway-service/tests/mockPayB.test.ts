import { beforeEach, describe, expect, it } from 'vitest';
import type { GatewayAdapter } from '../src/adapters/GatewayAdapter';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB, mapMockPayBCode } from '../src/adapters/MockPayB';

const request = { reference: 'ref-1', amountMinor: 100000, currency: 'NGN' };

describe('MockPayB', () => {
  let adapter: MockPayB;

  beforeEach(() => {
    adapter = new MockPayB();
  });

  it('is named mockpayb and fits the adapter interface', () => {
    const asAdapter: GatewayAdapter = adapter;

    expect(asAdapter.name).toBe('mockpayb');
  });

  describe('charge', () => {
    it('maps the provider code 09 to a pending status', async () => {
      expect(await adapter.charge(request)).toEqual({ status: 'pending', providerStatus: '09' });
    });

    it('gives the same answer when repeated with the same reference', async () => {
      expect(await adapter.charge(request)).toEqual(await adapter.charge(request));
    });

    it('reports the settled code when a charge is repeated after the provider settled it', async () => {
      await adapter.charge(request);
      adapter.setState('ref-1', '00');

      expect(await adapter.charge(request)).toEqual({ status: 'success', providerStatus: '00' });
      expect(await adapter.verify('ref-1')).toEqual({ status: 'success', providerStatus: '00' });
    });
  });

  describe('verify', () => {
    it('reports a freshly charged reference as pending', async () => {
      await adapter.charge(request);

      expect(await adapter.verify('ref-1')).toEqual({ status: 'pending', providerStatus: '09' });
    });

    it.each([
      ['00', 'success'],
      ['01', 'failed'],
      ['09', 'pending'],
    ])('maps the provider code %s to %s and keeps the raw code', async (code, status) => {
      await adapter.charge(request);
      adapter.setState('ref-1', code);

      expect(await adapter.verify('ref-1')).toEqual({ status, providerStatus: code });
    });

    it('throws when the provider reports a code it does not know', async () => {
      await adapter.charge(request);
      adapter.setState('ref-1', '99');

      await expect(adapter.verify('ref-1')).rejects.toThrow('unknown code');
    });

    it('throws for a reference that was never charged', async () => {
      await expect(adapter.verify('never-charged')).rejects.toThrow('never-charged');
    });
  });

  describe('mapMockPayBCode', () => {
    it.each([
      ['00', 'success'],
      ['01', 'failed'],
      ['09', 'pending'],
    ])('maps %s to %s', (code, status) => {
      expect(mapMockPayBCode(code)).toBe(status);
    });

    it.each(['99', '', '0', '9', '000', 'SUCCESS', 'toString'])('throws for the unknown code "%s"', (code) => {
      expect(() => mapMockPayBCode(code)).toThrow('unknown code');
    });
  });

  describe('against MockPayA', () => {
    it.each([
      ['SUCCESSFUL', '00', 'success'],
      ['FAILED', '01', 'failed'],
      ['PENDING', '09', 'pending'],
    ])('both providers normalise %s and code %s to %s', async (stateA, codeB, status) => {
      const mockPayA = new MockPayA();

      await mockPayA.charge(request);
      mockPayA.setState('ref-1', stateA);
      await adapter.charge(request);
      adapter.setState('ref-1', codeB);

      expect((await mockPayA.verify('ref-1')).status).toBe(status);
      expect((await adapter.verify('ref-1')).status).toBe(status);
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