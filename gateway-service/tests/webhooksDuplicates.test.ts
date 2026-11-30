import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';
import { createApp } from '../src/app';
import { ProviderRouter } from '../src/core/router';
import { sign } from '../src/core/signature';
import { runMigrations } from '../src/migrationRunner';
import { WebhookEventsRepository } from '../src/webhookEventsRepository';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

const secret = 'webhook-secret';
const event = JSON.stringify({ event_id: 'evt-1', ref: 'fund-1', state: 'SUCCESSFUL' });

describe('duplicate webhook events', () => {
  let db: IsolatedDb;
  let events: WebhookEventsRepository;
  let app: ReturnType<typeof createApp>;

  const deliver = (provider: string, payload: string, signature = sign(payload, secret)) =>
    request(app)
      .post(`/webhooks/${provider}`)
      .set('Content-Type', 'application/json')
      .set('X-Signature', signature)
      .send(payload);

  const rows = async () => (await db.pool.query('SELECT * FROM webhook_events ORDER BY created_at')).rows;

  beforeAll(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
    events = new WebhookEventsRepository(db.pool);
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query('DELETE FROM webhook_events');
    const providers = new ProviderRouter([new MockPayA(), new MockPayB()], 'mockpaya');
    app = createApp({ webhooks: { providers, events, webhookSecret: secret } });
  });

  it('answers 200 every time and stores one row when the same event arrives 4 times', async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const response = await deliver('mockpaya', event);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ received: true });
    }

    expect(await rows()).toHaveLength(1);
  });

  it('stores one row when 4 copies of the event arrive at the same moment', async () => {
    const responses = await Promise.all(Array.from({ length: 4 }, () => deliver('mockpaya', event)));

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200]);
    expect(await rows()).toHaveLength(1);
  });

  it('keeps the first body when a later delivery of the same event differs', async () => {
    const changed = JSON.stringify({ event_id: 'evt-1', ref: 'fund-1', state: 'FAILED' });

    await deliver('mockpaya', event);
    const response = await deliver('mockpaya', changed);

    expect(response.status).toBe(200);

    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0].raw_body).toBe(event);
  });

  it('treats the same event id from another provider as a different event', async () => {
    const fromB = JSON.stringify({ id: 'evt-1', txnId: 'fund-1', code: '00' });

    await deliver('mockpaya', event);
    await deliver('mockpayb', fromB);

    const stored = await rows();
    expect(stored.map((row) => row.provider).sort()).toEqual(['mockpaya', 'mockpayb']);
  });

  it('leaves an event that was already processed exactly as it was', async () => {
    await deliver('mockpaya', event);
    const id = (await rows())[0].id as string;
    await events.markStatus(id, 'processed');
    const before = (await rows())[0];

    const response = await deliver('mockpaya', event);

    expect(response.status).toBe(200);

    const after = (await rows())[0];
    expect(after.status).toBe('processed');
    expect(after.attempts).toBe(before.attempts);
    expect((after.updated_at as Date).getTime()).toBe((before.updated_at as Date).getTime());
  });

  it('still rejects a repeat whose signature is wrong', async () => {
    await deliver('mockpaya', event);

    const response = await deliver('mockpaya', event, sign(event, 'another-secret'));

    expect(response.status).toBe(401);
    expect(await rows()).toHaveLength(1);
  });
});