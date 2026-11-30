import { randomUUID } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { ProviderRouter } from '../core/router';
import { sign } from '../core/signature';
import type { GatewayStatus } from '../core/status';
import type { GatewayTransactionsRepository } from '../gatewayTransactionsRepository';

// Development only: it signs webhooks with the real secret, so it must never run in production.
export interface MockControlDeps {
  providers: ProviderRouter;
  transactions: GatewayTransactionsRepository;
  webhookSecret: string;
  enabled: boolean;
  // Posts a signed webhook to the service's own webhook endpoint and returns the HTTP status.
  deliver: (provider: string, body: string, signature: string) => Promise<number>;
}

export function isMockControlEnabled(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV !== 'production';
}

const MAX_TIMES = 20;
const STATUSES: GatewayStatus[] = ['success', 'failed', 'pending'];

// Each mock provider's own words for the three statuses.
const WORDS = new Map<string, Record<GatewayStatus, string>>([
  ['mockpaya', { success: 'SUCCESSFUL', failed: 'FAILED', pending: 'PENDING' }],
  ['mockpayb', { success: '00', failed: '01', pending: '09' }],
]);

interface Fired {
  eventId: string;
  reference: string;
  word: string;
  amountMinor: number;
  currency: string;
}

// The payload in the shape the provider uses, so the real webhook route reads it as it would a real one.
function payloadFor(provider: string, fired: Fired): object {
  if (provider === 'mockpaya') {
    return { event_id: fired.eventId, ref: fired.reference, state: fired.word, amount: fired.amountMinor, currency: fired.currency };
  }

  return { id: fired.eventId, txnId: fired.reference, code: fired.word, amt: fired.amountMinor, ccy: fired.currency };
}

export function createMockControlRouter(deps: MockControlDeps): Router {
  const router = Router();

  router.post('/mock/:provider/fire', express.json(), async (req: Request, res: Response) => {
    if (!deps.enabled) {
      res.status(404).json({ message: 'Mock control is switched off.', code: 'mock_control_disabled' });
      return;
    }

    const provider = String(req.params.provider);
    const words = WORDS.get(provider);

    if (words === undefined) {
      res.status(404).json({ message: 'Unknown provider.', code: 'unknown_provider' });
      return;
    }

    const body = (typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const errors: Record<string, string> = {};

    if (typeof body.reference !== 'string' || body.reference === '') {
      errors.reference = 'reference is required.';
    }

    if (typeof body.status !== 'string' || !STATUSES.includes(body.status as GatewayStatus)) {
      errors.status = 'status must be success, failed or pending.';
    }

    const times = body.times === undefined ? 1 : body.times;

    if (typeof times !== 'number' || !Number.isInteger(times) || times < 1 || times > MAX_TIMES) {
      errors.times = `times must be a whole number from 1 to ${MAX_TIMES}.`;
    }

    if (body.eventId !== undefined && (typeof body.eventId !== 'string' || body.eventId === '' || body.eventId.length > 255)) {
      errors.eventId = 'eventId must be a non-empty string of at most 255 characters.';
    }

    if (Object.keys(errors).length > 0) {
      res.status(400).json({ message: 'The request body is invalid.', code: 'validation_error', errors });
      return;
    }

    const charge = await deps.transactions.findByReference(body.reference as string);

    if (charge === null) {
      res.status(404).json({ message: 'No charge with this reference.', code: 'charge_not_found' });
      return;
    }

    // One event id for the whole call, so the deliveries are repeats of one event.
    const eventId = typeof body.eventId === 'string' ? body.eventId : randomUUID();
    const payload = JSON.stringify(
      payloadFor(provider, {
        eventId,
        reference: charge.reference,
        word: words[body.status as GatewayStatus],
        amountMinor: charge.amountMinor,
        currency: charge.currency,
      }),
    );
    const signature = sign(payload, deps.webhookSecret);
    const statuses: number[] = [];

    for (let delivery = 0; delivery < (times as number); delivery += 1) {
      statuses.push(await deps.deliver(provider, payload, signature));
    }

    res.status(200).json({ eventId, deliveries: statuses.length, statuses });
  });

  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (typeof error === 'object' && error !== null && (error as { type?: unknown }).type === 'entity.parse.failed') {
      res.status(400).json({ message: 'The request body is not valid JSON.', code: 'invalid_json' });
      return;
    }

    next(error);
  });

  return router;
}