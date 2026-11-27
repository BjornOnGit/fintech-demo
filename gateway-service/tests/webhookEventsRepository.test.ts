import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrationRunner';
import { WebhookEventsRepository, type NewWebhookEvent } from '../src/webhookEventsRepository';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

const event = (overrides: Partial<NewWebhookEvent> = {}): NewWebhookEvent => ({
  provider: 'mockpaya',
  eventId: 'evt-1',
  reference: 'ref-1',
  rawBody: '{"id":"evt-1"}',
  signatureValid: true,
  ...overrides,
});

describe('WebhookEventsRepository', () => {
  let db: IsolatedDb;
  let repository: WebhookEventsRepository;

  const rows = async () => (await db.pool.query('SELECT * FROM webhook_events ORDER BY created_at')).rows;

  beforeEach(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
    repository = new WebhookEventsRepository(db.pool);
  });

  afterEach(async () => {
    await db.drop();
  });

  describe('insertIfNew', () => {
    it('returns true and stores the raw event as received', async () => {
      expect(await repository.insertIfNew(event())).toBe(true);

      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        provider: 'mockpaya',
        event_id: 'evt-1',
        reference: 'ref-1',
        raw_body: '{"id":"evt-1"}',
        signature_valid: true,
        status: 'received',
        attempts: 0,
      });
    });

    it('returns false for the same provider and event id and keeps one row', async () => {
      expect(await repository.insertIfNew(event())).toBe(true);
      expect(await repository.insertIfNew(event())).toBe(false);

      expect(await rows()).toHaveLength(1);
    });

    it('keeps the first body when a duplicate arrives with a different one', async () => {
      await repository.insertIfNew(event({ rawBody: 'first' }));
      await repository.insertIfNew(event({ rawBody: 'second' }));

      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0].raw_body).toBe('first');
    });

    it('treats the same event id from another provider as new', async () => {
      expect(await repository.insertIfNew(event())).toBe(true);
      expect(await repository.insertIfNew(event({ provider: 'mockpayb' }))).toBe(true);

      expect(await rows()).toHaveLength(2);
    });

    it('stores a null reference when none is given', async () => {
      await repository.insertIfNew(event({ reference: undefined }));

      expect((await rows())[0].reference).toBeNull();
    });

    it('lets exactly one of several simultaneous inserts win', async () => {
      const results = await Promise.all(Array.from({ length: 5 }, () => repository.insertIfNew(event())));

      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await rows()).toHaveLength(1);
    });
  });

  describe('markStatus', () => {
    const insertAndGetId = async (eventId = 'evt-1'): Promise<string> => {
      await repository.insertIfNew(event({ eventId }));
      const result = await db.pool.query('SELECT id FROM webhook_events WHERE event_id = $1', [eventId]);
      return result.rows[0].id;
    };

    it.each(['processing', 'processed', 'failed'] as const)('sets the status to %s', async (status) => {
      const id = await insertAndGetId();

      await repository.markStatus(id, status);

      expect((await rows())[0].status).toBe(status);
    });

    it('moves updated_at forward', async () => {
      const id = await insertAndGetId();
      await db.pool.query(`UPDATE webhook_events SET updated_at = now() - interval '1 hour' WHERE id = $1`, [id]);
      const before = (await rows())[0].updated_at as Date;

      await repository.markStatus(id, 'processed');

      expect(((await rows())[0].updated_at as Date).getTime()).toBeGreaterThan(before.getTime());
    });

    it('leaves other events untouched', async () => {
      const first = await insertAndGetId('evt-1');
      await insertAndGetId('evt-2');

      await repository.markStatus(first, 'processed');

      const statuses = Object.fromEntries((await rows()).map((row) => [row.event_id, row.status]));
      expect(statuses).toEqual({ 'evt-1': 'processed', 'evt-2': 'received' });
    });

    it('throws for an unknown id', async () => {
      const unknown = randomUUID();

      await expect(repository.markStatus(unknown, 'processed')).rejects.toThrow(unknown);
    });
  });
});