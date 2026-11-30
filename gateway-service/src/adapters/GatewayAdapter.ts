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

// Who a webhook is about, read from the provider's own payload shape.
export interface WebhookIdentity {
  eventId: string;
  reference: string | null;
}

// What a webhook says about the payment, in the gateway's own terms.
export interface WebhookDetails {
  amountMinor: number;
  currency: string;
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
  // Reads the event id and the reference out of this provider's webhook body. Lenient on purpose,
  // so an event can always be stored: it throws only when the body is not a JSON object or has no
  // usable event id. A missing reference is not an error.
  parseWebhook(rawBody: string): WebhookIdentity;
  // Reads the payment details out of a stored webhook body. Strict on purpose: it throws when the
  // amount, currency or status is missing, malformed or unknown, so a damaged event is reported
  // instead of acted on.
  readWebhook(rawBody: string): WebhookDetails;
}