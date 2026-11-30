import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { WalletServerError } from '../src/clients/walletClient';
import { ProviderRouter } from '../src/core/router';
import { WebhookProcessor } from '../src/core/webhookProcessor';
import { retryWebhooks } from '../src/core/webhookRetry';
import { GatewayTransactionsRepository } from '../src/gatewayTransactionsRepository';
import { runMigrations } from '../src/migrationRunner';
import { WebhookEventsRepository } from '../src/webhookEventsRepository';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');
const ACCOUNT_ID = '01a1fe65-dbb5-7ee1-8901-090d393916df';
const down = () => new WalletServerError(503, 'The wallet failed (503)');

const event = (reference: string, eventId: string) =>
  JSON.stringify({ event_id: eventId, ref: reference, state: 'SUCCESSFUL', amount: 100000, currency: 'NGN' });

describe('retrying webhook events', () => {
  let db: IsolatedDb;
  let events: WebhookEventsRepository;
  let transactions: GatewayTransactionsRepository;
  let processor: WebhookProcessor;
  const creditFunding = vi.fn();

  // A charge and a stored event for it; returns the event's id.
  const setUp = async (reference: string) => {
    await transactions.create({ reference, provider: 'mockpaya', kind: 'charge', amountMinor: 100000, currency: 'NGN', accountId: ACCOUNT_ID });
    await events.insertIfNew({ provider: 'mockpaya', eventId: `evt-${reference}`, reference, rawBody: event(reference, `evt-${reference}`), signatureValid: true });

    return (await db.pool.query('SELECT id FROM webhook_events WHERE reference = $1', [reference])).rows[0].id as string;
  };

  beforeAll(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
    events = new WebhookEventsRepository(db.pool);
    transactions = new GatewayTransactionsRepository(db.pool);
    processor = new WebhookProcessor({
      events,
      transactions,
      providers: new ProviderRouter([new MockPayA()], 'mockpaya'),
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

  describe('claimFailed', () => {
    it('takes a failed event that has attempts left, counts the attempt and clears the old reason', async () => {
      const id = await setUp('fund-1');
      await events.claim(id);
      await events.markFailed(id, 'because');

      const claimed = await events.claimFailed(id, 5);

      expect(claimed).toMatchObject({ id, status: 'processing', attempts: 2, failureReason: null });
    });

    it.each([
      ['an event that is not failed', async (id: string) => events.markStatus(id, 'processed')],
      ['an event with no attempts left', async (id: string) => db.pool.query(`UPDATE webhook_events SET status = 'failed', attempts = 5 WHERE id = $1`, [id])],
    ])('returns null and changes nothing for %s', async (_name, prepare) => {
      const id = await setUp('fund-1');
      await prepare(id);
      const before = await events.findById(id);

      expect(await events.claimFailed(id, 5)).toBeNull();
      expect(await events.findById(id)).toEqual(before);
    });

    it('returns null for an id it does not have, and lets exactly one of several claims win', async () => {
      expect(await events.claimFailed(randomUUID(), 5)).toBeNull();

      const id = await setUp('fund-1');
      await events.markFailed(id, 'because');
      const results = await Promise.all(Array.from({ length: 5 }, () => events.claimFailed(id, 5)));

      expect(results.filter((result) => result !== null)).toHaveLength(1);
    });
  });

  describe('processor.retry', () => {
    it('finishes a failed event once the wallet has recovered', async () => {
      creditFunding.mockRejectedValueOnce(down());
      const id = await setUp('fund-1');

      expect(await processor.process(id)).toMatchObject({ outcome: 'failed' });
      expect(await events.findById(id)).toMatchObject({ status: 'failed', attempts: 1 });

      const result = await processor.retry(id);

      expect(result).toEqual({ outcome: 'processed', transitioned: false });
      expect(creditFunding).toHaveBeenCalledTimes(2);
      expect(await events.findById(id)).toMatchObject({ status: 'processed', attempts: 2, failureReason: null });
      expect(await transactions.findByReference('fund-1')).toMatchObject({ status: 'success' });
    });

    it('fails again, with the new reason and one more attempt, while the wallet is still down', async () => {
      creditFunding.mockRejectedValue(down());
      const id = await setUp('fund-1');

      await processor.process(id);
      const result = await processor.retry(id);

      expect(result).toMatchObject({ outcome: 'failed' });
      expect(await events.findById(id)).toMatchObject({ status: 'failed', attempts: 2 });
    });

    it('stops after the maximum number of attempts', async () => {
      creditFunding.mockRejectedValue(down());
      const id = await setUp('fund-1');

      await processor.process(id);
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await processor.retry(id, 5);
      }

      expect(await events.findById(id)).toMatchObject({ status: 'failed', attempts: 5 });
      expect(creditFunding).toHaveBeenCalledTimes(5);
      expect(await processor.retry(id, 5)).toEqual({ outcome: 'skipped' });
    });

    it('skips an event that is not failed, and throws for one it does not have', async () => {
      const id = await setUp('fund-1');

      expect(await processor.retry(id)).toEqual({ outcome: 'skipped' });
      await expect(processor.retry(randomUUID())).rejects.toThrow('not found');
    });
  });

  describe('retryWebhooks', () => {
    const states = async () =>
      Object.fromEntries((await db.pool.query('SELECT reference, status, attempts FROM webhook_events')).rows.map((row) => [row.reference, `${row.status}/${row.attempts}`]));

    it('processes waiting events and retries failed ones with attempts left, and leaves the rest alone', async () => {
      await setUp('fund-1'); // never processed
      const failedId = await setUp('fund-2'); // failed, will be retried
      await events.claim(failedId);
      await events.markFailed(failedId, 'Wallet credit failed');
      const exhaustedId = await setUp('fund-3'); // failed, no attempts left
      await db.pool.query(`UPDATE webhook_events SET status = 'failed', attempts = 5 WHERE id = $1`, [exhaustedId]);
      const doneId = await setUp('fund-4'); // already processed
      await events.markStatus(doneId, 'processed');

      const summary = await retryWebhooks({ events, processor });

      expect(summary).toEqual({ processed: 2, failed: 0, skipped: 0, errors: 0 });
      expect(await states()).toEqual({
        'fund-1': 'processed/1',
        'fund-2': 'processed/2',
        'fund-3': 'failed/5',
        'fund-4': 'processed/0',
      });
    });

    it('counts events that fail again, and finishes them on a later run once the wallet is back', async () => {
      creditFunding.mockRejectedValue(down());
      await setUp('fund-1');
      await setUp('fund-2');

      expect(await retryWebhooks({ events, processor })).toEqual({ processed: 0, failed: 2, skipped: 0, errors: 0 });

      creditFunding.mockResolvedValue({ created: true });

      expect(await retryWebhooks({ events, processor })).toEqual({ processed: 2, failed: 0, skipped: 0, errors: 0 });
    });

    it('carries on after an event that throws, and counts it as an error', async () => {
      await setUp('fund-1');
      await setUp('fund-2');
      const real = processor.process.bind(processor);
      vi.spyOn(processor, 'process').mockImplementationOnce(async () => {
        throw new Error('database went away');
      });
      vi.spyOn(processor, 'process').mockImplementation(real);

      const summary = await retryWebhooks({ events, processor });

      expect(summary).toEqual({ processed: 1, failed: 0, skipped: 0, errors: 1 });
    });

    it('does nothing when nothing is waiting', async () => {
      expect(await retryWebhooks({ events, processor })).toEqual({ processed: 0, failed: 0, skipped: 0, errors: 0 });
    });
  });
});