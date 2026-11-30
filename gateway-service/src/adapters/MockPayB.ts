import type { GatewayStatus } from '../core/status';
import type {
  AdapterResult,
  ChargeRequest,
  GatewayAdapter,
  PayoutRequest,
  WebhookDetails,
  WebhookIdentity,
} from './GatewayAdapter';
import { readWebhookDetails, readWebhookIdentity } from './webhookIdentity';

// The shape MockPayB answers with: a different one from MockPayA, a numeric-style code instead of a word.
export interface MockPayBChargeResponse {
  txnId: string;
  code: string;
}

// A Map, not a plain object, so a code such as "toString" is not found on the prototype.
const CODE_TO_STATUS = new Map<string, GatewayStatus>([
  ['00', 'success'],
  ['01', 'failed'],
  ['09', 'pending'],
]);

const PENDING_CODE = '09';

export function mapMockPayBCode(code: string): GatewayStatus {
  const status = CODE_TO_STATUS.get(code);

  if (status === undefined) {
    throw new Error(`MockPayB returned an unknown code: "${code}"`);
  }

  return status;
}

export class MockPayB implements GatewayAdapter {
  readonly name = 'mockpayb';

  // The code the mock provider currently gives for each reference.
  private readonly codes = new Map<string, string>();

  // Test and dev hook: makes the mock provider report `code` for `reference` from now on.
  setState(reference: string, code: string): void {
    this.codes.set(reference, code);
  }

  // The first charge for a reference starts it as pending (09). A repeat reports whatever the
  // provider says now and changes nothing, so repeating a charge never repeats its effect.
  async charge(request: ChargeRequest): Promise<AdapterResult> {
    const code = this.codes.get(request.reference) ?? PENDING_CODE;
    this.codes.set(request.reference, code);

    const response: MockPayBChargeResponse = { txnId: request.reference, code };

    return { status: mapMockPayBCode(response.code), providerStatus: response.code };
  }

  async verify(reference: string): Promise<AdapterResult> {
    const code = this.codes.get(reference);

    if (code === undefined) {
      throw new Error(`MockPayB has no charge with reference ${reference}`);
    }

    return { status: mapMockPayBCode(code), providerStatus: code };
  }

  parseWebhook(rawBody: string): WebhookIdentity {
    return readWebhookIdentity(rawBody, 'id', 'txnId');
  }

  readWebhook(rawBody: string): WebhookDetails {
    return readWebhookDetails(rawBody, { amount: 'amt', currency: 'ccy', state: 'code' }, mapMockPayBCode);
  }

  async payout(_request: PayoutRequest): Promise<AdapterResult> {
    throw new Error('Payouts are not supported by mockpayb');
  }

  async payoutStatus(_reference: string): Promise<AdapterResult> {
    throw new Error('Payouts are not supported by mockpayb');
  }
}