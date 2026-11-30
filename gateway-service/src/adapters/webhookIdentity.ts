import type { GatewayStatus } from '../core/status';
import type { WebhookDetails, WebhookIdentity } from './GatewayAdapter';

const MAX_EVENT_ID_LENGTH = 255;
const CURRENCY = /^[A-Z]{3}$/;

function parseJsonObject(rawBody: string): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new Error('The webhook body is not valid JSON');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('The webhook body is not a JSON object');
  }

  return parsed as Record<string, unknown>;
}

// Each provider names its fields differently, so the adapter says which ones to read.
export function readWebhookIdentity(rawBody: string, eventIdField: string, referenceField: string): WebhookIdentity {
  const fields = parseJsonObject(rawBody);
  const eventId = fields[eventIdField];

  if (typeof eventId !== 'string' || eventId === '' || eventId.length > MAX_EVENT_ID_LENGTH) {
    throw new Error(`The webhook has no usable "${eventIdField}"`);
  }

  const reference = fields[referenceField];

  return { eventId, reference: typeof reference === 'string' && reference !== '' ? reference : null };
}

export interface WebhookDetailFields {
  amount: string;
  currency: string;
  state: string;
}

// The amount is a whole number of kobo, and the provider's own status word goes through the
// provider's mapping, which throws for a word it does not know.
export function readWebhookDetails(
  rawBody: string,
  names: WebhookDetailFields,
  mapState: (state: string) => GatewayStatus,
): WebhookDetails {
  const fields = parseJsonObject(rawBody);

  const amountMinor = fields[names.amount];

  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error(`The webhook has no usable "${names.amount}"`);
  }

  const currency = fields[names.currency];

  if (typeof currency !== 'string' || !CURRENCY.test(currency)) {
    throw new Error(`The webhook has no usable "${names.currency}"`);
  }

  const providerStatus = fields[names.state];

  if (typeof providerStatus !== 'string' || providerStatus === '') {
    throw new Error(`The webhook has no usable "${names.state}"`);
  }

  return { amountMinor, currency, status: mapState(providerStatus), providerStatus };
}