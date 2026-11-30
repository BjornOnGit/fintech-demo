import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';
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

describe('WebhookProcessor.process', () => {
  let db: IsolatedDb;
  let events: WebhookEventsRepository;
  let transactions: GatewayTransactionsRepository;
  let processor: WebhookProcessor;

  // Stores an event the way the webhook route would and returns its id.
  const store = async (rawBody: string, provider = 'mockpaya', reference: string | null = 'fund-1', eventId = 'evt-1') => {
    await events.insertIfNew({ provider, eventId, reference, rawBody, signatureValid: true });

    return (await db.pool.query('SELECT id FROM webhook_events WHERE event_id = $1', [eventId])).rows[0].id as string;
  };

  const createCharge = (overrides: { provider?: string; amountMinor?: number; currency?: string } = {}) =>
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
      wallet: { creditFunding: async () => ({ created: true }) },
    });
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await db.pool.query('DELETE FROM webhook_events');
    await db.pool.query('DELETE FROM gateway_transactions');
  });

  describe('an event that does not fit', () => {
    it('is failed when its reference matches no charge', async () => {
      const id = await store(eventA());

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'failed', reason: 'Unknown reference "fund-1"' });
      expect(await events.findById(id)).toMatchObject({ status: 'failed', failureReason: 'Unknown reference "fund-1"' });
    });

    it('is failed when it names no reference at all', async () => {
      await createCharge();
      const id = await store(JSON.stringify({ event_id: 'evt-1', state: 'SUCCESSFUL', amount: 100000, currency: 'NGN' }), 'mockpaya', null);

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'failed', reason: 'The event names no reference' });
      expect((await events.findById(id))?.status).toBe('failed');
    });

    it('is failed when the amount differs, and the charge is left alone', async () => {
      await createCharge();
      const id = await store(eventA({ amount: 5000 }));

      const result = await processor.process(id);

      expect(result).toEqual({
        outcome: 'failed',
        reason: 'Amount mismatch: the event says 5000, the charge says 100000',
      });
      expect(await events.findById(id)).toMatchObject({ status: 'failed' });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'pending', amountMinor: 100000 });
    });

    it('is failed when the currency differs, and the charge is left alone', async () => {
      await createCharge();
      const id = await store(eventA({ currency: 'USD' }));

      const result = await processor.process(id);

      expect(result).toEqual({
        outcome: 'failed',
        reason: 'Currency mismatch: the event says USD, the charge says NGN',
      });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'pending' });
    });

    it('reports the amount first when both the amount and the currency differ', async () => {
      await createCharge();
      const id = await store(eventA({ amount: 5000, currency: 'USD' }));

      const result = await processor.process(id);

      expect(result).toMatchObject({ outcome: 'failed' });
      expect((result as { reason: string }).reason).toMatch(/^Amount mismatch/);
    });

    it.each([
      ['it is not JSON', 'not json'],
      ['it has no amount', JSON.stringify({ event_id: 'evt-1', ref: 'fund-1', state: 'SUCCESSFUL', currency: 'NGN' })],
      ['it has no currency', JSON.stringify({ event_id: 'evt-1', ref: 'fund-1', state: 'SUCCESSFUL', amount: 100000 })],
      ['its status is one the provider does not use', eventA({ state: 'BOGUS' })],
    ])('is failed as unreadable when %s', async (_name, rawBody) => {
      await createCharge();
      const id = await store(rawBody);

      const result = await processor.process(id);

      expect(result).toMatchObject({ outcome: 'failed' });
      expect((result as { reason: string }).reason).toMatch(/^Unreadable event: /);
      expect((await events.findById(id))?.status).toBe('failed');
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'pending' });
    });
  });

  describe('an event that fits its charge', () => {
    it('moves a pending charge to success and marks the event processed', async () => {
      await createCharge();
      const id = await store(eventA());

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'processed', transitioned: true });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'success', providerStatus: 'SUCCESSFUL' });
      expect(await events.findById(id)).toMatchObject({ status: 'processed', failureReason: null, attempts: 1 });
    });

    it('moves a pending charge to failed when the provider says it failed', async () => {
      await createCharge();
      const id = await store(eventA({ state: 'FAILED' }));

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'processed', transitioned: true });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'failed', providerStatus: 'FAILED' });
    });

    it.each([
      ['00', 'success'],
      ['01', 'failed'],
    ])('understands MockPayB code %s as %s', async (code, status) => {
      await createCharge({ provider: 'mockpayb' });
      const id = await store(eventB({ code }), 'mockpayb');

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'processed', transitioned: true });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status, providerStatus: code });
    });

    it('marks the event processed without touching a charge that is still pending', async () => {
      await createCharge();
      const id = await store(eventA({ state: 'PENDING' }));

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'processed', transitioned: false });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'pending', providerStatus: null });
      expect((await events.findById(id))?.status).toBe('processed');
    });
  });

  describe('events that arrive out of order', () => {
    const settle = async (first: Record<string, unknown>, second: Record<string, unknown>) => {
      await createCharge();
      const firstId = await store(eventA({ event_id: 'evt-1', ...first }), 'mockpaya', 'fund-1', 'evt-1');
      const secondId = await store(eventA({ event_id: 'evt-2', ...second }), 'mockpaya', 'fund-1', 'evt-2');

      return { first: await processor.process(firstId), second: await processor.process(secondId), secondId };
    };

    it('keeps a successful charge successful when a pending event arrives afterwards', async () => {
      const { first, second, secondId } = await settle({ state: 'SUCCESSFUL' }, { state: 'PENDING' });

      expect(first).toEqual({ outcome: 'processed', transitioned: true });
      expect(second).toEqual({ outcome: 'processed', transitioned: false });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'success', providerStatus: 'SUCCESSFUL' });
      expect(await events.findById(secondId)).toMatchObject({ status: 'processed', failureReason: null });
    });

    it('keeps a successful charge successful when a failed event arrives afterwards', async () => {
      const { second } = await settle({ state: 'SUCCESSFUL' }, { state: 'FAILED' });

      expect(second).toEqual({ outcome: 'processed', transitioned: false });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'success', providerStatus: 'SUCCESSFUL' });
    });

    it('keeps a failed charge failed when a success event arrives afterwards', async () => {
      const { second } = await settle({ state: 'FAILED' }, { state: 'SUCCESSFUL' });

      expect(second).toEqual({ outcome: 'processed', transitioned: false });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'failed', providerStatus: 'FAILED' });
    });

    it('leaves a charge alone when it was settled by someone else while the event was being processed', async () => {
      await createCharge();
      const id = await store(eventA({ state: 'SUCCESSFUL' }));
      const transition = transactions.transition.bind(transactions);
      vi.spyOn(transactions, 'transition').mockImplementationOnce(async (reference, from, to, providerStatus) => {
        await transactions.updateStatus(reference, 'failed', 'FAILED');

        return transition(reference, from, to, providerStatus);
      });

      const result = await processor.process(id);

      expect(result).toEqual({ outcome: 'processed', transitioned: false });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'failed', providerStatus: 'FAILED' });
      expect((await events.findById(id))?.status).toBe('processed');
    });
  });

  describe('an event that is not waiting to be processed', () => {
    it.each(['processing', 'processed', 'failed'] as const)('is skipped and left alone when it is %s', async (status) => {
      await createCharge();
      const id = await store(eventA());
      await events.markStatus(id, status);
      const before = await events.findById(id);

      expect(await processor.process(id)).toEqual({ outcome: 'skipped' });
      expect(await events.findById(id)).toEqual(before);
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'pending' });
    });

    it('does nothing the second time the same event is processed', async () => {
      await createCharge();
      const id = await store(eventA());

      await processor.process(id);
      const afterFirst = await events.findById(id);
      const chargeAfterFirst = await transactions.findByReference('fund-1');

      expect(await processor.process(id)).toEqual({ outcome: 'skipped' });
      expect(await events.findById(id)).toEqual(afterFirst);
      expect(await transactions.findByReference('fund-1')).toEqual(chargeAfterFirst);
    });

    it('lets exactly one of several simultaneous attempts process the event', async () => {
      await createCharge();
      const id = await store(eventA());

      const results = await Promise.all(Array.from({ length: 5 }, () => processor.process(id)));

      expect(results.filter((result) => result.outcome === 'processed')).toHaveLength(1);
      expect(results.filter((result) => result.outcome === 'skipped')).toHaveLength(4);
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'success' });
      expect((await events.findById(id))?.attempts).toBe(1);
    });
  });

  it('throws for an event id it does not have', async () => {
    const unknown = randomUUID();

    await expect(processor.process(unknown)).rejects.toThrow(unknown);
  });
});