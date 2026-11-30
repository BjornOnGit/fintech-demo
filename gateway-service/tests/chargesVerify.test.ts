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

describe('GET /charges/:reference/verify', () => {
  let db: IsolatedDb;
  let transactions: GatewayTransactionsRepository;
  let mockPayA: MockPayA;
  let mockPayB: MockPayB;
  let providers: ProviderRouter;
  let app: ReturnType<typeof createApp>;

  const createCharge = (reference = 'fund-1') =>
    request(app)
      .post('/charges')
      .send({ reference, amountMinor: 100000, currency: 'NGN', accountId: '01a1fe65-dbb5-7ee1-8901-090d393916df' });
  const verify = (reference = 'fund-1') => request(app).get(`/charges/${reference}/verify`);
  const stored = () => transactions.findByReference('fund-1');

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

  it('answers 404 for a reference it does not know', async () => {
    const response = await verify('nope');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('charge_not_found');
  });

  describe('moving forward', () => {
    it('moves a pending charge to success when the provider says SUCCESSFUL', async () => {
      await createCharge();
      mockPayA.setState('fund-1', 'SUCCESSFUL');

      const response = await verify();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ reference: 'fund-1', provider: 'mockpaya', status: 'success' });
      expect(await stored()).toMatchObject({ status: 'success', providerStatus: 'SUCCESSFUL' });
    });

    it('moves a pending charge to failed when the provider says FAILED', async () => {
      await createCharge();
      mockPayA.setState('fund-1', 'FAILED');

      const response = await verify();

      expect(response.body.status).toBe('failed');
      expect(await stored()).toMatchObject({ status: 'failed', providerStatus: 'FAILED' });
    });

    it('leaves a charge pending while the provider still says pending', async () => {
      await createCharge();
      mockPayA.setState('fund-1', 'PENDING');

      const response = await verify();

      expect(response.status).toBe(200);
      expect(response.body.status).toBe('pending');
      expect(await stored()).toMatchObject({ status: 'pending', providerStatus: null });
    });

    it('asks the provider that handled the charge, not the current primary', async () => {
      providers = new ProviderRouter([mockPayA, mockPayB], 'mockpayb');
      app = createApp({ charges: { providers, transactions } });
      await createCharge();

      providers = new ProviderRouter([mockPayA, mockPayB], 'mockpaya');
      app = createApp({ charges: { providers, transactions } });
      mockPayB.setState('fund-1', '00');

      const response = await verify();

      expect(response.body).toEqual({ reference: 'fund-1', provider: 'mockpayb', status: 'success' });
    });
  });

  describe('never going backwards', () => {
    it('keeps a successful charge successful when the provider later says pending', async () => {
      await createCharge();
      mockPayA.setState('fund-1', 'SUCCESSFUL');
      await verify();

      mockPayA.setState('fund-1', 'PENDING');
      const response = await verify();

      expect(response.status).toBe(200);
      expect(response.body.status).toBe('success');
      expect(await stored()).toMatchObject({ status: 'success', providerStatus: 'SUCCESSFUL' });
    });

    it('keeps a failed charge failed when the provider later says SUCCESSFUL', async () => {
      await createCharge();
      mockPayA.setState('fund-1', 'FAILED');
      await verify();

      mockPayA.setState('fund-1', 'SUCCESSFUL');
      const response = await verify();

      expect(response.body.status).toBe('failed');
      expect(await stored()).toMatchObject({ status: 'failed', providerStatus: 'FAILED' });
    });

    it('does not overwrite a status that changed while the provider was being asked', async () => {
      await createCharge();
      vi.spyOn(mockPayA, 'verify').mockImplementation(async () => {
        await transactions.updateStatus('fund-1', 'failed', 'FAILED');

        return { status: 'success', providerStatus: 'SUCCESSFUL' };
      });

      const response = await verify();

      expect(response.status).toBe(200);
      expect(response.body.status).toBe('failed');
      expect(await stored()).toMatchObject({ status: 'failed', providerStatus: 'FAILED' });
    });

    it('answers two simultaneous verifications with the same result', async () => {
      await createCharge();
      mockPayA.setState('fund-1', 'SUCCESSFUL');

      const [first, second] = await Promise.all([verify(), verify()]);

      expect(first.body.status).toBe('success');
      expect(second.body.status).toBe('success');
      expect((await stored())?.status).toBe('success');
    });
  });

  describe('provider trouble', () => {
    it('answers 502 and changes nothing when the provider cannot be reached', async () => {
      await createCharge();
      vi.spyOn(mockPayA, 'verify').mockRejectedValue(new Error('provider down'));

      const response = await verify();

      expect(response.status).toBe(502);
      expect(response.body.code).toBe('provider_unavailable');
      expect(await stored()).toMatchObject({ status: 'pending' });
    });

    it('counts failed verifications towards moving new charges to the other provider', async () => {
      await createCharge();
      vi.spyOn(mockPayA, 'verify').mockRejectedValue(new Error('provider down'));

      for (let i = 0; i < 3; i += 1) {
        expect((await verify()).status).toBe(502);
      }

      const next = await createCharge('fund-2');

      expect(next.body.provider).toBe('mockpayb');
    });
  });
});