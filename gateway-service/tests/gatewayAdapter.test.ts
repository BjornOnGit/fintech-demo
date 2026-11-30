import { describe, expect, it } from 'vitest';
import type {
  AdapterResult,
  ChargeRequest,
  GatewayAdapter,
  PayoutRequest,
  WebhookDetails,
  WebhookIdentity,
} from '../src/adapters/GatewayAdapter';

class FakeAdapter implements GatewayAdapter {
  readonly name = 'fake';

  async charge(_request: ChargeRequest): Promise<AdapterResult> {
    return { status: 'pending', providerStatus: 'INITIATED' };
  }

  async verify(_reference: string): Promise<AdapterResult> {
    return { status: 'success', providerStatus: 'SUCCESSFUL' };
  }

  async payout(_request: PayoutRequest): Promise<AdapterResult> {
    return { status: 'pending', providerStatus: 'QUEUED' };
  }

  async payoutStatus(_reference: string): Promise<AdapterResult> {
    return { status: 'failed', providerStatus: 'REJECTED' };
  }

  parseWebhook(_rawBody: string): WebhookIdentity {
    return { eventId: 'evt-1', reference: 'ref-1' };
  }

  readWebhook(_rawBody: string): WebhookDetails {
    return { amountMinor: 100000, currency: 'NGN', status: 'success', providerStatus: 'SUCCESSFUL' };
  }
}

describe('GatewayAdapter', () => {
  it('returns a normalised status and the raw provider status from every method', async () => {
    const adapter: GatewayAdapter = new FakeAdapter();

    expect(adapter.name).toBe('fake');
    expect(await adapter.charge({ reference: 'ref-1', amountMinor: 100000, currency: 'NGN' })).toEqual({
      status: 'pending',
      providerStatus: 'INITIATED',
    });
    expect(await adapter.verify('ref-1')).toEqual({ status: 'success', providerStatus: 'SUCCESSFUL' });
    expect(
      await adapter.payout({ reference: 'ref-2', amountMinor: 50000, currency: 'NGN', destination: '0803' }),
    ).toEqual({ status: 'pending', providerStatus: 'QUEUED' });
    expect(await adapter.payoutStatus('ref-2')).toEqual({ status: 'failed', providerStatus: 'REJECTED' });
  });

  it('reads who a webhook is about and what it says', () => {
    const adapter: GatewayAdapter = new FakeAdapter();

    expect(adapter.parseWebhook('{}')).toEqual({ eventId: 'evt-1', reference: 'ref-1' });
    expect(adapter.readWebhook('{}')).toEqual({
      amountMinor: 100000,
      currency: 'NGN',
      status: 'success',
      providerStatus: 'SUCCESSFUL',
    });
  });

  it('only allows normalised statuses in a result', () => {
    // @ts-expect-error a provider word such as SUCCESSFUL is not a normalised status
    const result: AdapterResult = { status: 'SUCCESSFUL', providerStatus: 'SUCCESSFUL' };

    expect(result.providerStatus).toBe('SUCCESSFUL');
  });
});