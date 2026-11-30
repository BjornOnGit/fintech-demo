import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

const payloads = {
  mockpaya: { event_id: 'evt-1', ref: 'fund-1', state: 'SUCCESSFUL' },
  mockpayb: { id: 'evt-1', txnId: 'fund-1', code: '00' },
};
const bodyFor = (provider: keyof typeof payloads) => JSON.stringify(payloads[provider]);
const body = bodyFor('mockpaya');

describe('POST /webhooks/:provider', () => {
  let db: IsolatedDb;
  let events: WebhookEventsRepository;
  let app: ReturnType<typeof createApp>;

  const post = (provider: string, payload: string, signature?: string, contentType = 'application/json') => {
    const req = request(app).post(`/webhooks/${provider}`).set('Content-Type', contentType);

    return (signature === undefined ? req : req.set('X-Signature', signature)).send(payload);
  };

  const rows = async () => (await db.pool.query('SELECT * FROM webhook_events ORDER BY created_at')).rows;
  const rowCount = async () => (await rows()).length;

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

  describe('a bad or missing signature', () => {
    it('answers 401 and stores nothing when the signature is missing', async () => {
      const insert = vi.spyOn(events, 'insertIfNew');

      const response = await post('mockpaya', body);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_signature');
      expect(insert).not.toHaveBeenCalled();
      expect(await rowCount()).toBe(0);
    });

    it.each([
      ['one made with the wrong secret', sign(body, 'another-secret')],
      ['one for a different body', sign(`${body} `, secret)],
      ['an empty one', ''],
      ['a garbage one', 'not-a-signature'],
      ['one with a sha256= prefix', `sha256=${sign(body, secret)}`],
    ])('answers 401 and stores nothing for %s', async (_name, signature) => {
      const insert = vi.spyOn(events, 'insertIfNew');

      const response = await post('mockpaya', body, signature);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_signature');
      expect(insert).not.toHaveBeenCalled();
      expect(await rowCount()).toBe(0);
    });

    it('answers 401 when the body was changed after it was signed', async () => {
      const response = await post('mockpaya', body.replace('SUCCESSFUL', 'FAILED'), sign(body, secret));

      expect(response.status).toBe(401);
      expect(await rowCount()).toBe(0);
    });
  });

  describe('a correct signature', () => {
    it('is acknowledged with 200', async () => {
      const response = await post('mockpaya', body, sign(body, secret));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ received: true });
    });

    it('is accepted whatever content type the provider uses', async () => {
      const response = await post('mockpaya', body, sign(body, secret), 'text/plain');

      expect(response.status).toBe(200);
      expect(await rowCount()).toBe(1);
    });

    it.each(['mockpaya', 'mockpayb'] as const)('stores one received event from %s and does not process it', async (provider) => {
      const payload = bodyFor(provider);

      const response = await post(provider, payload, sign(payload, secret));

      expect(response.status).toBe(200);

      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        provider,
        event_id: 'evt-1',
        reference: 'fund-1',
        raw_body: payload,
        signature_valid: true,
        status: 'received',
        attempts: 0,
      });
    });

    it('stores the exact bytes it was sent, not a re-formatted copy', async () => {
      const oddlySpaced = '{"event_id":   "evt-9",\n  "ref": "fund-1", "note": "café ₦"}';

      const response = await post('mockpaya', oddlySpaced, sign(oddlySpaced, secret));

      expect(response.status).toBe(200);
      expect((await rows())[0].raw_body).toBe(oddlySpaced);
    });

    it('stores an event that names no reference, with a null reference', async () => {
      const payload = JSON.stringify({ event_id: 'evt-2', state: 'SUCCESSFUL' });

      const response = await post('mockpaya', payload, sign(payload, secret));

      expect(response.status).toBe(200);
      expect((await rows())[0]).toMatchObject({ event_id: 'evt-2', reference: null });
    });

    it.each([
      ['text that is not JSON', 'not json'],
      ['a JSON array', '[]'],
      ['an object without an event id', '{"ref":"fund-1"}'],
      ['an empty event id', '{"event_id":""}'],
      ['the other provider\'s shape', JSON.stringify(payloads.mockpayb)],
    ])('answers 400 and stores nothing for a signed body that is %s', async (_name, payload) => {
      const response = await post('mockpaya', payload, sign(payload, secret));

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('invalid_event');
      expect(await rowCount()).toBe(0);
    });
  });

  it('answers 404 for a provider it does not have, even with a correct signature', async () => {
    const response = await post('nope', body, sign(body, secret));

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('unknown_provider');
    expect(await rowCount()).toBe(0);
  });
});