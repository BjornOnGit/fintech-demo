import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrationRunner';
import { WebhookEventsRepository } from '../src/webhookEventsRepository';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

describe('WebhookEventsRepository.claim', () => {
  let db: IsolatedDb;
  let repository: WebhookEventsRepository;

  const store = async (): Promise<string> => {
    await repository.insertIfNew({
      provider: 'mockpaya',
      eventId: 'evt-1',
      reference: 'fund-1',
      rawBody: '{}',
      signatureValid: true,
    });

    return (await db.pool.query('SELECT id FROM webhook_events')).rows[0].id;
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

  it('takes a received event, marks it processing, counts the attempt and returns it', async () => {
    const id = await store();

    const claimed = await repository.claim(id);

    expect(claimed).toMatchObject({ id, status: 'processing', attempts: 1 });
    expect(await repository.findById(id)).toEqual(claimed);
  });

  it('moves updated_at forward', async () => {
    const id = await store();
    await db.pool.query(`UPDATE webhook_events SET updated_at = now() - interval '1 hour'`);
    const before = (await repository.findById(id))!.updatedAt;

    const claimed = await repository.claim(id);

    expect(claimed!.updatedAt.getTime()).toBeGreaterThan(before.getTime());
  });

  it.each(['processing', 'processed', 'failed'] as const)(
    'returns null and changes nothing for an event that is %s',
    async (status) => {
      const id = await store();
      await repository.markStatus(id, status);
      const before = await repository.findById(id);

      expect(await repository.claim(id)).toBeNull();
      expect(await repository.findById(id)).toEqual(before);
    },
  );

  it('returns null for an id it does not have', async () => {
    expect(await repository.claim(randomUUID())).toBeNull();
  });

  it('lets exactly one of several simultaneous claims win', async () => {
    const id = await store();

    const results = await Promise.all(Array.from({ length: 5 }, () => repository.claim(id)));

    expect(results.filter((result) => result !== null)).toHaveLength(1);
    expect((await repository.findById(id))?.attempts).toBe(1);
  });
});