import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';
import { createApp } from '../src/app';
import { ProviderRouter } from '../src/core/router';
import { GatewayTransactionsRepository } from '../src/gatewayTransactionsRepository';
import { runMigrations } from '../src/migrationRunner';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

const ACCOUNT_ID = '01a1fe65-dbb5-7ee1-8901-090d393916df';
const body = { reference: 'fund-1', amountMinor: 100000, currency: 'NGN', accountId: ACCOUNT_ID };

describe('POST /charges', () => {
  let db: IsolatedDb;
  let transactions: GatewayTransactionsRepository;
  let mockPayA: MockPayA;
  let mockPayB: MockPayB;
  let providers: ProviderRouter;
  let app: ReturnType<typeof createApp>;

  const post = (payload: object) => request(app).post('/charges').send(payload);

  const rowCount = async () =>
    (await db.pool.query('SELECT count(*)::int AS count FROM gateway_transactions')).rows[0].count as number;

  beforeAll(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
    transactions = new GatewayTransactionsRepository(db.pool);
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query('DELETE FROM gateway_transactions');
    mockPayA = new MockPayA();
    mockPayB = new MockPayB();
    providers = new ProviderRouter([mockPayA, mockPayB], 'mockpaya');
    app = createApp({ charges: { providers, transactions } });
  });

  describe('a valid charge', () => {
    it('answers 201 with the reference and stores a pending charge', async () => {
      const response = await post(body);

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ reference: 'fund-1', provider: 'mockpaya', status: 'pending' });

      expect(await transactions.findByReference('fund-1')).toMatchObject({
        provider: 'mockpaya',
        kind: 'charge',
        status: 'pending',
        amountMinor: 100000,
        currency: 'NGN',
        accountId: ACCOUNT_ID,
      });
      expect(await rowCount()).toBe(1);
    });

    it('stores the account in lower case, whatever case it was sent in', async () => {
      const response = await post({ ...body, accountId: ACCOUNT_ID.toUpperCase() });

      expect(response.status).toBe(201);
      expect((await transactions.findByReference('fund-1'))?.accountId).toBe(ACCOUNT_ID);
    });

    it('does not tell the provider which wallet account the charge is for', async () => {
      const charge = vi.spyOn(mockPayA, 'charge');

      await post(body);

      expect(charge).toHaveBeenCalledWith({ reference: 'fund-1', amountMinor: 100000, currency: 'NGN' });
    });

    it('charges the selected provider with the reference', async () => {
      await post(body);

      expect(await mockPayA.verify('fund-1')).toEqual({ status: 'pending', providerStatus: 'INITIATED' });
    });

    it('uses the configured primary provider', async () => {
      providers = new ProviderRouter([mockPayA, mockPayB], 'mockpayb');
      app = createApp({ charges: { providers, transactions } });

      const response = await post(body);

      expect(response.body.provider).toBe('mockpayb');
      expect(await mockPayB.verify('fund-1')).toEqual({ status: 'pending', providerStatus: '09' });
    });
  });

  describe('repeating a reference', () => {
    it('answers 200 with the same charge and does not charge the provider again', async () => {
      const charge = vi.spyOn(mockPayA, 'charge');

      const first = await post(body);
      const second = await post(body);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body).toEqual(first.body);
      expect(charge).toHaveBeenCalledTimes(1);
      expect(await rowCount()).toBe(1);
    });

    it('answers 409 when the amount differs and keeps the original', async () => {
      await post(body);

      const response = await post({ ...body, amountMinor: 200000 });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('reference_conflict');
      expect((await transactions.findByReference('fund-1'))?.amountMinor).toBe(100000);
    });

    it('answers 409 when the account differs, and keeps the original account', async () => {
      await post(body);

      const response = await post({ ...body, accountId: '01a1eb55-5b7b-743d-b02d-ddafdaad4e05' });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('reference_conflict');
      expect((await transactions.findByReference('fund-1'))?.accountId).toBe(ACCOUNT_ID);
    });

    it('treats the same account sent in a different letter case as the same charge', async () => {
      await post(body);

      const response = await post({ ...body, accountId: ACCOUNT_ID.toUpperCase() });

      expect(response.status).toBe(200);
    });

    it('answers 409 when the currency differs', async () => {
      await post(body);

      const response = await post({ ...body, currency: 'USD' });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('reference_conflict');
    });

    it('lets simultaneous requests share one charge', async () => {
      const [first, second] = await Promise.all([post(body), post(body)]);

      expect([first.status, second.status].sort()).toEqual([200, 201]);
      expect(second.body).toEqual(first.body);
      expect(await rowCount()).toBe(1);
    });
  });

  describe('invalid input', () => {
    it.each([
      ['an empty body', {}, 'reference'],
      ['an array instead of an object', [], 'reference'],
      ['an empty reference', { ...body, reference: '' }, 'reference'],
      ['a reference with a slash', { ...body, reference: 'a/b' }, 'reference'],
      ['a reference that is too long', { ...body, reference: 'a'.repeat(256) }, 'reference'],
      ['an amount of zero', { ...body, amountMinor: 0 }, 'amountMinor'],
      ['a negative amount', { ...body, amountMinor: -1 }, 'amountMinor'],
      ['a fractional amount', { ...body, amountMinor: 10.5 }, 'amountMinor'],
      ['an amount sent as text', { ...body, amountMinor: '100000' }, 'amountMinor'],
      ['an amount too large to hold exactly', { ...body, amountMinor: 2 ** 53 }, 'amountMinor'],
      ['a lowercase currency', { ...body, currency: 'ngn' }, 'currency'],
      ['a missing currency', { reference: 'fund-1', amountMinor: 100000, accountId: ACCOUNT_ID }, 'currency'],
      ['a missing account id', { reference: 'fund-1', amountMinor: 100000, currency: 'NGN' }, 'accountId'],
      ['an account id that is not a UUID', { ...body, accountId: '12345' }, 'accountId'],
      ['an account id sent as a number', { ...body, accountId: 12345 }, 'accountId'],
    ])('answers 400 for %s and does nothing', async (_name, payload, field) => {
      const charge = vi.spyOn(mockPayA, 'charge');

      const response = await post(payload);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('validation_error');
      expect(response.body.errors).toHaveProperty(field);
      expect(charge).not.toHaveBeenCalled();
      expect(await rowCount()).toBe(0);
    });

    it('answers 400 for a body that is not valid JSON', async () => {
      const response = await request(app).post('/charges').set('Content-Type', 'application/json').send('{"reference":');

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('invalid_json');
    });
  });

  describe('provider trouble', () => {
    it('answers 502 and stores nothing when the provider cannot be reached', async () => {
      vi.spyOn(mockPayA, 'charge').mockRejectedValue(new Error('provider down'));

      const response = await post(body);

      expect(response.status).toBe(502);
      expect(response.body.code).toBe('provider_unavailable');
      expect(await rowCount()).toBe(0);
    });

    it('moves to the other provider after three failed requests', async () => {
      vi.spyOn(mockPayA, 'charge').mockRejectedValue(new Error('provider down'));

      for (const reference of ['r1', 'r2', 'r3']) {
        expect((await post({ ...body, reference })).status).toBe(502);
      }

      const response = await post({ ...body, reference: 'r4' });

      expect(response.status).toBe(201);
      expect(response.body.provider).toBe('mockpayb');
      expect(await rowCount()).toBe(1);
    });

    it('answers 503 when no provider is healthy', async () => {
      for (const name of ['mockpaya', 'mockpayb']) {
        for (let i = 0; i < 3; i += 1) {
          providers.recordFailure(name);
        }
      }

      const response = await post(body);

      expect(response.status).toBe(503);
      expect(response.body.code).toBe('no_provider_available');
      expect(await rowCount()).toBe(0);
    });
  });
});