import type { GatewayStatus } from '../core/status';

// `reference` is the idempotency key: calling charge or payout again with the same reference
// must never repeat the effect at the provider.
export interface ChargeRequest {
  reference: string;
  amountMinor: number;
  currency: string;
}

export interface PayoutRequest {
  reference: string;
  amountMinor: number;
  currency: string;
  destination: string;
}

// What every adapter returns: the normalised status the rest of the gateway works with, plus the
// provider's own status word, kept as received for `gateway_transactions.provider_status`.
export interface AdapterResult {
  status: GatewayStatus;
  providerStatus: string;
}

// An adapter throws when its provider cannot be reached or answers with a state it does not know,
// and leaves it to the caller (router, routes) to decide what that means.
export interface GatewayAdapter {
  readonly name: string;
  charge(request: ChargeRequest): Promise<AdapterResult>;
  verify(reference: string): Promise<AdapterResult>;
  payout(request: PayoutRequest): Promise<AdapterResult>;
  payoutStatus(reference: string): Promise<AdapterResult>;
}