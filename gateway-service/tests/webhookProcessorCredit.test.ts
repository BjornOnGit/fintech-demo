import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';
import {
  WalletNetworkError,
  WalletRequestError,
  WalletServerError,
  WalletTimeoutError,
} from '../src/clients/walletClient';
import { ProviderRouter } from '../src/core/router';
import { WebhookProcessor } from '../src/core/webhookProcessor';
import { GatewayTransactionsRepository } from '../src/gatewayTransactionsRepository';
import { runMigrations } from '../src/migrationRunner';
import { WebhookEventsRepository } from '../src/webhookEventsRepository';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');
const ACCOUNT_ID = '01a1fe65-dbb5-7ee1-8901-090d393916df';

const eventA = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ event_id: 'evt-1', ref: 'fund-1', state: 'SUCCESSFUL', amount: 100000, currency: 'NGN', ...overrides });
const eventB = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ id: 'evt-1', txnId: 'fund-1', code: '00', amt: 100000, ccy: 'NGN', ...overrides });

describe('WebhookProcessor.process (crediting the wallet)', () => {
  let db: IsolatedDb;
  let events: WebhookEventsRepository;
  let transactions: GatewayTransactionsRepository;
  let processor: WebhookProcessor;
  const creditFunding = vi.fn();

  const store = async (rawBody: string, provider = 'mockpaya', eventId = 'evt-1') => {
    await events.insertIfNew({ provider, eventId, reference: 'fund-1', rawBody, signatureValid: true });

    return (await db.pool.query('SELECT id FROM webhook_events WHERE event_id = $1', [eventId])).rows[0].id as string;
  };

  const createCharge = (overrides: { provider?: string; accountId?: string | null } = {}) =>
    transactions.create({ reference: 'fund-1', provider: 'mockpaya', kind: 'charge', amountMinor: 100000, currency: 'NGN', accountId: ACCOUNT_ID, ...overrides });

  beforeAll(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
    events = new WebhookEventsRepository(db.pool);
    transactions = new GatewayTransactionsRepository(db.pool);
    processor = new WebhookProcessor({
      events,
      transactions,
      providers: new ProviderRouter([new MockPayA(), new MockPayB()], 'mockpaya'),
      wallet: { creditFunding },
    });
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    creditFunding.mockReset();
    creditFunding.mockResolvedValue({ created: true });
    await db.pool.query('DELETE FROM webhook_events');
    await db.pool.query('DELETE FROM gateway_transactions');
  });

  describe('a successful payment', () => {
    it('credits the wallet once, with the charge\'s own reference, account and amount, then marks the event processed', async () => {
      await createCharge();
      const id = await store(eventA());

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'processed', transitioned: true });
      expect(creditFunding).toHaveBeenCalledTimes(1);
      expect(creditFunding).toHaveBeenCalledWith({ reference: 'fund-1', accountId: ACCOUNT_ID, amountMinor: 100000 });
      expect(await events.findById(id)).toMatchObject({ status: 'processed', failureReason: null });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'success' });
    });

    it('credits for MockPayB too', async () => {
      await createCharge({ provider: 'mockpayb' });
      const id = await store(eventB(), 'mockpayb');

      await processor.process(id);

      expect(creditFunding).toHaveBeenCalledTimes(1);
    });

    it('makes one credit call for one event, however many times it is processed or delivered', async () => {
      await createCharge();
      const payload = eventA();
      for (let delivery = 0; delivery < 4; delivery += 1) {
        await events.insertIfNew({ provider: 'mockpaya', eventId: 'evt-1', reference: 'fund-1', rawBody: payload, signatureValid: true });
      }
      const id = (await db.pool.query('SELECT id FROM webhook_events')).rows[0].id as string;

      await processor.process(id);
      await processor.process(id);

      expect(creditFunding).toHaveBeenCalledTimes(1);
    });

    it('makes one credit call when several processors take the same event at once', async () => {
      await createCharge();
      const id = await store(eventA());

      await Promise.all(Array.from({ length: 5 }, () => processor.process(id)));

      expect(creditFunding).toHaveBeenCalledTimes(1);
    });

    it('asks the wallet again for a new success event about a charge that is already successful', async () => {
      await createCharge();
      await processor.process(await store(eventA(), 'mockpaya', 'evt-1'));
      creditFunding.mockResolvedValue({ created: false });

      const result = await processor.process(await store(eventA({ event_id: 'evt-2' }), 'mockpaya', 'evt-2'));

      expect(result).toEqual({ outcome: 'processed', transitioned: false });
      expect(creditFunding).toHaveBeenCalledTimes(2);
    });
  });

  describe('events that must not credit', () => {
    it.each([
      ['a pending event', eventA({ state: 'PENDING' })],
      ['a failed event', eventA({ state: 'FAILED' })],
      ['an event with the wrong amount', eventA({ amount: 5000 })],
      ['an event with the wrong currency', eventA({ currency: 'USD' })],
      ['an event that cannot be read', 'not json'],
    ])('does not credit for %s', async (_name, payload) => {
      await createCharge();
      const id = await store(payload);

      await processor.process(id);

      expect(creditFunding).not.toHaveBeenCalled();
    });

    it('does not credit for a success event about a charge that already failed', async () => {
      await createCharge();
      await processor.process(await store(eventA({ state: 'FAILED' }), 'mockpaya', 'evt-1'));

      const result = await processor.process(await store(eventA({ event_id: 'evt-2' }), 'mockpaya', 'evt-2'));

      expect(result).toEqual({ outcome: 'processed', transitioned: false });
      expect(creditFunding).not.toHaveBeenCalled();
    });

    it('fails a success event for a charge with no account, before the charge changes', async () => {
      await createCharge({ accountId: null });
      const id = await store(eventA());

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'failed', reason: 'The charge names no account to credit' });
      expect(creditFunding).not.toHaveBeenCalled();
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'pending' });
    });
  });

  describe('the wallet failing', () => {
    it.each([
      ['WalletServerError', new WalletServerError(503, 'The wallet failed (503)')],
      ['WalletNetworkError', new WalletNetworkError('The wallet could not be reached')],
      ['WalletTimeoutError', new WalletTimeoutError('The wallet did not answer within 5000 ms')],
      ['WalletRequestError', new WalletRequestError(422, undefined, 'The amount is invalid')],
    ])('keeps the event failed and stores the %s', async (name, error) => {
      creditFunding.mockRejectedValue(error);
      await createCharge();
      const id = await store(eventA());

      const result = await processor.process(id);

      const reason = `Wallet credit failed: ${name}: ${error.message}`;
      expect(result).toEqual({ outcome: 'failed', reason });
      expect(await events.findById(id)).toMatchObject({ status: 'failed', failureReason: reason, attempts: 1 });
    });

    it('leaves the charge successful, so a retry can finish the credit', async () => {
      creditFunding.mockRejectedValue(new WalletServerError(503, 'The wallet failed (503)'));
      await createCharge();

      await processor.process(await store(eventA()));

      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'success', providerStatus: 'SUCCESSFUL' });
    });

    it('does not throw when the wallet is down', async () => {
      creditFunding.mockRejectedValue(new Error('boom'));
      await createCharge();
      const id = await store(eventA());

      await expect(processor.process(id)).resolves.toMatchObject({ outcome: 'failed' });
    });
  });
});