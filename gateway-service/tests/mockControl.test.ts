import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';
import { createApp } from '../src/app';
import { ProviderRouter } from '../src/core/router';
import { sign, verify } from '../src/core/signature';
import { WebhookProcessor } from '../src/core/webhookProcessor';
import { GatewayTransactionsRepository } from '../src/gatewayTransactionsRepository';
import { runMigrations } from '../src/migrationRunner';
import { isMockControlEnabled } from '../src/routes/mockControl';
import { WebhookEventsRepository } from '../src/webhookEventsRepository';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');
const secret = 'webhook-secret';
const ACCOUNT_ID = '01a1fe65-dbb5-7ee1-8901-090d393916df';

describe('POST /mock/:provider/fire', () => {
  let db: IsolatedDb;
  let events: WebhookEventsRepository;
  let transactions: GatewayTransactionsRepository;
  let providers: ProviderRouter;
  let app: ReturnType<typeof createApp>;
  let enabled: boolean;
  const creditFunding = vi.fn();
  const deliver = vi.fn(async (provider: string, body: string, signature: string) =>
    (await request(app).post(`/webhooks/${provider}`).set('Content-Type', 'application/json').set('X-Signature', signature).send(body)).status,
  );

  const fire = (provider: string, payload: object) => request(app).post(`/mock/${provider}/fire`).send(payload);
  const stored = async () => (await db.pool.query('SELECT * FROM webhook_events ORDER BY created_at')).rows;
  const createCharge = (provider = 'mockpaya') =>
    transactions.create({ reference: 'fund-1', provider, kind: 'charge', amountMinor: 100000, currency: 'NGN', accountId: ACCOUNT_ID });

  beforeAll(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
    events = new WebhookEventsRepository(db.pool);
    transactions = new GatewayTransactionsRepository(db.pool);
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query('DELETE FROM webhook_events');
    await db.pool.query('DELETE FROM gateway_transactions');
    deliver.mockClear();
    creditFunding.mockReset();
    creditFunding.mockResolvedValue({ created: true });
    enabled = true;
    providers = new ProviderRouter([new MockPayA(), new MockPayB()], 'mockpaya');
    app = createApp({
      webhooks: { providers, events, webhookSecret: secret },
      mockControl: { providers, transactions, webhookSecret: secret, deliver, get enabled() { return enabled; } },
    });
  });

  it('delivers the same signed event 4 times and ends up with one stored event', async () => {
    await createCharge();

    const response = await fire('mockpaya', { reference: 'fund-1', status: 'success', times: 4 });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ deliveries: 4, statuses: [200, 200, 200, 200] });
    expect(deliver).toHaveBeenCalledTimes(4);
    expect(await stored()).toHaveLength(1);
  });

  it('sends one delivery by default, and signs what it sends', async () => {
    await createCharge();

    await fire('mockpaya', { reference: 'fund-1', status: 'success' });

    expect(deliver).toHaveBeenCalledTimes(1);
    const [provider, body, signature] = deliver.mock.calls[0];
    expect(provider).toBe('mockpaya');
    expect(signature).toBe(sign(body, secret));
    expect(verify(body, signature, secret)).toBe(true);
  });

  it.each([
    ['mockpaya', 'success', { state: 'SUCCESSFUL', ref: 'fund-1', amount: 100000, currency: 'NGN' }],
    ['mockpaya', 'failed', { state: 'FAILED' }],
    ['mockpaya', 'pending', { state: 'PENDING' }],
    ['mockpayb', 'success', { code: '00', txnId: 'fund-1', amt: 100000, ccy: 'NGN' }],
    ['mockpayb', 'failed', { code: '01' }],
    ['mockpayb', 'pending', { code: '09' }],
  ])('speaks %s\'s own shape for %s, using the charge\'s amount and currency', async (provider, status, expected) => {
    await createCharge(provider);

    await fire(provider, { reference: 'fund-1', status });

    expect(JSON.parse(deliver.mock.calls[0][1])).toMatchObject(expected);
  });

  it('uses one event id for all the deliveries of a call, a new one for the next call, and honours an explicit one', async () => {
    await createCharge();

    const first = await fire('mockpaya', { reference: 'fund-1', status: 'pending', times: 2 });
    const second = await fire('mockpaya', { reference: 'fund-1', status: 'pending' });
    const explicit = await fire('mockpaya', { reference: 'fund-1', status: 'pending', eventId: 'my-event' });

    expect(second.body.eventId).not.toBe(first.body.eventId);
    expect(explicit.body.eventId).toBe('my-event');
    expect((await stored()).map((row) => row.event_id).sort()).toEqual([first.body.eventId, second.body.eventId, 'my-event'].sort());
  });

  it('produces an event the processor can work through', async () => {
    await createCharge();
    await fire('mockpaya', { reference: 'fund-1', status: 'success', times: 3 });
    const processor = new WebhookProcessor({ events, transactions, providers, wallet: { creditFunding } });

    const result = await processor.process((await stored())[0].id);

    expect(result).toEqual({ outcome: 'processed', transitioned: true });
    expect(creditFunding).toHaveBeenCalledTimes(1);
  });

  describe('what it refuses', () => {
    it('answers 404 and delivers nothing for a provider or charge it does not have', async () => {
      await createCharge();

      expect((await fire('nope', { reference: 'fund-1', status: 'success' })).status).toBe(404);
      expect((await fire('mockpaya', { reference: 'no-such-charge', status: 'success' })).status).toBe(404);
      expect(deliver).not.toHaveBeenCalled();
    });

    it.each([
      ['a missing reference', { status: 'success' }, 'reference'],
      ['an unknown status', { reference: 'fund-1', status: 'SUCCESSFUL' }, 'status'],
      ['zero deliveries', { reference: 'fund-1', status: 'success', times: 0 }, 'times'],
      ['too many deliveries', { reference: 'fund-1', status: 'success', times: 21 }, 'times'],
      ['a fractional count', { reference: 'fund-1', status: 'success', times: 1.5 }, 'times'],
      ['a count sent as text', { reference: 'fund-1', status: 'success', times: '4' }, 'times'],
    ])('answers 400 for %s and delivers nothing', async (_name, payload, field) => {
      await createCharge();

      const response = await fire('mockpaya', payload);

      expect(response.status).toBe(400);
      expect(response.body.errors).toHaveProperty(field);
      expect(deliver).not.toHaveBeenCalled();
    });

    it('answers 400 for a body that is not valid JSON', async () => {
      const response = await request(app).post('/mock/mockpaya/fire').set('Content-Type', 'application/json').send('{"reference":');

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('invalid_json');
    });
  });

  describe('being switched off', () => {
    it('answers 404 and delivers nothing when disabled', async () => {
      await createCharge();
      enabled = false;

      const response = await fire('mockpaya', { reference: 'fund-1', status: 'success', times: 4 });

      expect(response.status).toBe(404);
      expect(response.body.code).toBe('mock_control_disabled');
      expect(deliver).not.toHaveBeenCalled();
      expect(await stored()).toHaveLength(0);
    });

    it.each([
      [{ NODE_ENV: 'production' }, false],
      [{ NODE_ENV: 'development' }, true],
      [{ NODE_ENV: 'test' }, true],
      [{}, true],
    ])('is %j enabled: %s', (env, expected) => {
      expect(isMockControlEnabled(env)).toBe(expected);
    });
  });
});