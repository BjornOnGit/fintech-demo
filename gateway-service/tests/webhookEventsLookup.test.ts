import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrationRunner';
import { WebhookEventsRepository } from '../src/webhookEventsRepository';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

describe('WebhookEventsRepository findById and markFailed', () => {
  let db: IsolatedDb;
  let repository: WebhookEventsRepository;

  const store = async (eventId = 'evt-1'): Promise<string> => {
    await repository.insertIfNew({
      provider: 'mockpaya',
      eventId,
      reference: 'fund-1',
      rawBody: '{"event_id":"evt-1"}',
      signatureValid: true,
    });

    return (await db.pool.query('SELECT id FROM webhook_events WHERE event_id = $1', [eventId])).rows[0].id;
  };

  beforeAll(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
    repository = new WebhookEventsRepository(db.pool);
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query('DELETE FROM webhook_events');
  });

  describe('findById', () => {
    it('returns the stored event', async () => {
      const id = await store();

      const event = await repository.findById(id);

      expect(event).toMatchObject({
        id,
        provider: 'mockpaya',
        eventId: 'evt-1',
        reference: 'fund-1',
        rawBody: '{"event_id":"evt-1"}',
        signatureValid: true,
        status: 'received',
        failureReason: null,
        attempts: 0,
      });
      expect(event?.createdAt).toBeInstanceOf(Date);
      expect(event?.updatedAt).toBeInstanceOf(Date);
    });

    it('returns null for an id it does not have', async () => {
      expect(await repository.findById(randomUUID())).toBeNull();
    });
  });

  describe('markFailed', () => {
    it('sets the status to failed and records the reason', async () => {
      const id = await store();

      await repository.markFailed(id, 'Unknown reference "fund-1"');

      expect(await repository.findById(id)).toMatchObject({
        status: 'failed',
        failureReason: 'Unknown reference "fund-1"',
      });
    });

    it('moves updated_at forward', async () => {
      const id = await store();
      await db.pool.query(`UPDATE webhook_events SET updated_at = now() - interval '1 hour'`);
      const before = (await repository.findById(id))!.updatedAt;

      await repository.markFailed(id, 'because');

      expect((await repository.findById(id))!.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    });

    it('leaves other events untouched', async () => {
      const first = await store('evt-1');
      const second = await store('evt-2');

      await repository.markFailed(first, 'because');

      expect(await repository.findById(second)).toMatchObject({ status: 'received', failureReason: null });
    });

    it('throws for an id it does not have', async () => {
      const unknown = randomUUID();

      await expect(repository.markFailed(unknown, 'because')).rejects.toThrow(unknown);
    });
  });
});