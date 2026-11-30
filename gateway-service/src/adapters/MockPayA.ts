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

// The shape MockPayA answers with when a charge is created.
export interface MockPayAChargeResponse {
  ref: string;
  state: string;
}

// A Map, not a plain object, so a state such as "toString" is not found on the prototype.
const STATE_TO_STATUS = new Map<string, GatewayStatus>([
  ['INITIATED', 'pending'],
  ['PENDING', 'pending'],
  ['SUCCESSFUL', 'success'],
  ['FAILED', 'failed'],
]);

export function mapMockPayAState(state: string): GatewayStatus {
  const status = STATE_TO_STATUS.get(state);

  if (status === undefined) {
    throw new Error(`MockPayA returned an unknown state: "${state}"`);
  }

  return status;
}

export class MockPayA implements GatewayAdapter {
  readonly name = 'mockpaya';

  // What the mock provider currently says about each reference, in its own words.
  private readonly states = new Map<string, string>();

  // Test and dev hook: makes the mock provider report `state` for `reference` from now on.
  setState(reference: string, state: string): void {
    this.states.set(reference, state);
  }

  // The first charge for a reference starts it as INITIATED. A repeat reports whatever the
  // provider says now and changes nothing, so repeating a charge never repeats its effect.
  async charge(request: ChargeRequest): Promise<AdapterResult> {
    const state = this.states.get(request.reference) ?? 'INITIATED';
    this.states.set(request.reference, state);

    const response: MockPayAChargeResponse = { ref: request.reference, state };

    return { status: mapMockPayAState(response.state), providerStatus: response.state };
  }

  async verify(reference: string): Promise<AdapterResult> {
    const state = this.states.get(reference);

    if (state === undefined) {
      throw new Error(`MockPayA has no charge with reference ${reference}`);
    }

    return { status: mapMockPayAState(state), providerStatus: state };
  }

  parseWebhook(rawBody: string): WebhookIdentity {
    return readWebhookIdentity(rawBody, 'event_id', 'ref');
  }

  readWebhook(rawBody: string): WebhookDetails {
    return readWebhookDetails(rawBody, { amount: 'amount', currency: 'currency', state: 'state' }, mapMockPayAState);
  }

  async payout(_request: PayoutRequest): Promise<AdapterResult> {
    throw new Error('Payouts are not supported by mockpaya');
  }

  async payoutStatus(_reference: string): Promise<AdapterResult> {
    throw new Error('Payouts are not supported by mockpaya');
  }
}