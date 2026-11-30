import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type {
  GatewayTransaction,
  GatewayTransactionsRepository,
} from '../gatewayTransactionsRepository';
import { canTransition } from '../core/status';
import type { ProviderRouter } from '../core/router';

export interface ChargesDeps {
  providers: ProviderRouter;
  transactions: GatewayTransactionsRepository;
}

interface ChargeInput {
  reference: string;
  amountMinor: number;
  currency: string;
  accountId: string;
}

const REFERENCE = /^[A-Za-z0-9._:-]{1,255}$/;
const CURRENCY = /^[A-Z]{3}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseChargeInput(body: unknown): { value: ChargeInput } | { errors: Record<string, string> } {
  const input = (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}) as Record<
    string,
    unknown
  >;
  const errors: Record<string, string> = {};

  if (typeof input.reference !== 'string' || !REFERENCE.test(input.reference)) {
    errors.reference = 'reference is required: 1 to 255 letters, digits, dots, dashes, underscores or colons.';
  }

  if (typeof input.amountMinor !== 'number' || !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    errors.amountMinor = 'amountMinor must be a positive whole number of kobo.';
  }

  if (typeof input.currency !== 'string' || !CURRENCY.test(input.currency)) {
    errors.currency = 'currency must be a three-letter uppercase code such as NGN.';
  }

  if (typeof input.accountId !== 'string' || !UUID.test(input.accountId)) {
    errors.accountId = 'accountId must be the UUID of the wallet account to credit.';
  }

  if (Object.keys(errors).length > 0) {
    return { errors };
  }

  return {
    value: {
      reference: input.reference as string,
      amountMinor: input.amountMinor as number,
      currency: input.currency as string,
      accountId: (input.accountId as string).toLowerCase(),
    },
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505';
}

function isBodyParseError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { type?: unknown }).type === 'entity.parse.failed';
}

function summary(transaction: GatewayTransaction) {
  return { reference: transaction.reference, provider: transaction.provider, status: transaction.status };
}

// A reference that already exists is the same charge when everything matches (answer 200 with it,
// without charging the provider again) and a conflict when anything differs.
function answerForExisting(res: Response, existing: GatewayTransaction, requested: ChargeInput): void {
  const same =
    existing.kind === 'charge' &&
    existing.amountMinor === requested.amountMinor &&
    existing.currency === requested.currency &&
    existing.accountId === requested.accountId;

  if (same) {
    res.status(200).json(summary(existing));
    return;
  }

  res.status(409).json({
    message: 'A transaction with this reference already exists with different details.',
    code: 'reference_conflict',
  });
}

export function createChargesRouter({ providers, transactions }: ChargesDeps): Router {
  const router = Router();

  router.post('/charges', express.json(), async (req: Request, res: Response) => {
    const parsed = parseChargeInput(req.body);

    if ('errors' in parsed) {
      res.status(400).json({ message: 'The request body is invalid.', code: 'validation_error', errors: parsed.errors });
      return;
    }

    const input = parsed.value;
    const existing = await transactions.findByReference(input.reference);

    if (existing) {
      answerForExisting(res, existing, input);
      return;
    }

    let adapter;

    try {
      adapter = providers.select();
    } catch {
      res.status(503).json({ message: 'No payment provider is available.', code: 'no_provider_available' });
      return;
    }

    try {
      await adapter.charge({ reference: input.reference, amountMinor: input.amountMinor, currency: input.currency });
    } catch {
      providers.recordFailure(adapter.name);
      res.status(502).json({ message: 'The payment provider could not be reached.', code: 'provider_unavailable' });
      return;
    }

    providers.recordSuccess(adapter.name);

    try {
      const created = await transactions.create({ ...input, provider: adapter.name, kind: 'charge' });

      res.status(201).json(summary(created));
    } catch (error) {
      // A simultaneous request with the same reference stored its row first.
      const winner = isUniqueViolation(error) ? await transactions.findByReference(input.reference) : null;

      if (!winner) {
        throw error;
      }

      answerForExisting(res, winner, input);
    }
  });

  router.get('/charges/:reference/verify', async (req: Request, res: Response) => {
    const reference = String(req.params.reference);
    const transaction = await transactions.findByReference(reference);

    if (!transaction) {
      res.status(404).json({ message: 'No charge with this reference.', code: 'charge_not_found' });
      return;
    }

    // Ask the provider that handled this charge, which may not be the primary any more.
    const adapter = providers.get(transaction.provider);
    let result;

    try {
      result = await adapter.verify(reference);
    } catch {
      providers.recordFailure(adapter.name);
      res.status(502).json({ message: 'The payment provider could not be reached.', code: 'provider_unavailable' });
      return;
    }

    providers.recordSuccess(adapter.name);

    let current = transaction;

    if (canTransition(transaction.status, result.status)) {
      const moved = await transactions.transition(reference, transaction.status, result.status, result.providerStatus);

      // null means another request moved it first, so report whatever it is now.
      current = moved ?? (await transactions.findByReference(reference)) ?? transaction;
    }

    res.status(200).json(summary(current));
  });

  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (isBodyParseError(error)) {
      res.status(400).json({ message: 'The request body is not valid JSON.', code: 'invalid_json' });
      return;
    }

    next(error);
  });

  return router;
}