import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GatewayTransactionsRepository, type NewGatewayTransaction } from '../src/gatewayTransactionsRepository';
import { runMigrations } from '../src/migrationRunner';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

const charge = (overrides: Partial<NewGatewayTransaction> = {}): NewGatewayTransaction => ({
  reference: 'ref-1',
  provider: 'mockpaya',
  kind: 'charge',
  amountMinor: 100000,
  currency: 'NGN',
  ...overrides,
});

describe('GatewayTransactionsRepository', () => {
  let db: IsolatedDb;
  let repository: GatewayTransactionsRepository;

  const rowCount = async () =>
    (await db.pool.query('SELECT count(*)::int AS count FROM gateway_transactions')).rows[0].count as number;

  beforeAll(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
    repository = new GatewayTransactionsRepository(db.pool);
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query('DELETE FROM gateway_transactions');
  });

  describe('create', () => {
    it('stores a pending transaction and returns it', async () => {
      const created = await repository.create(charge());

      expect(created.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(created).toMatchObject({
        reference: 'ref-1',
        provider: 'mockpaya',
        kind: 'charge',
        status: 'pending',
        providerStatus: null,
        amountMinor: 100000,
        currency: 'NGN',
      });
      expect(typeof created.amountMinor).toBe('number');
      expect(created.createdAt).toBeInstanceOf(Date);
      expect(created.updatedAt).toBeInstanceOf(Date);
      expect(await rowCount()).toBe(1);
    });

    it('stores the given currency', async () => {
      await repository.create(charge({ currency: 'USD' }));

      expect((await repository.findByReference('ref-1'))?.currency).toBe('USD');
    });

    it('rejects a currency that is not a three-letter uppercase code', async () => {
      await expect(repository.create(charge({ currency: 'ngn' }))).rejects.toMatchObject({ code: '23514' });
      expect(await rowCount()).toBe(0);
    });

    it('accepts a payout', async () => {
      expect((await repository.create(charge({ kind: 'payout' }))).kind).toBe('payout');
    });

    it('rejects a second transaction with the same reference', async () => {
      await repository.create(charge());

      await expect(repository.create(charge())).rejects.toMatchObject({ code: '23505' });
      expect(await rowCount()).toBe(1);
    });

    it.each([0, -1, 10.5, 2 ** 53, Number.NaN])('rejects amountMinor %s before touching the database', async (amountMinor) => {
      await expect(repository.create(charge({ amountMinor }))).rejects.toThrow('amountMinor');
      expect(await rowCount()).toBe(0);
    });

    it('round-trips the largest safe amount as a number', async () => {
      await repository.create(charge({ amountMinor: Number.MAX_SAFE_INTEGER }));

      const found = await repository.findByReference('ref-1');

      expect(found?.amountMinor).toBe(Number.MAX_SAFE_INTEGER);
      expect(typeof found?.amountMinor).toBe('number');
    });
  });

  describe('findByReference', () => {
    it('returns the stored transaction', async () => {
      const created = await repository.create(charge());

      expect(await repository.findByReference('ref-1')).toEqual(created);
    });

    it('returns null for an unknown reference', async () => {
      expect(await repository.findByReference('nope')).toBeNull();
    });
  });

  describe('updateStatus', () => {
    it('sets the status and provider status and returns the updated transaction', async () => {
      await repository.create(charge());

      const updated = await repository.updateStatus('ref-1', 'success', 'SUCCESSFUL');

      expect(updated).toMatchObject({ reference: 'ref-1', status: 'success', providerStatus: 'SUCCESSFUL' });
      expect(await repository.findByReference('ref-1')).toEqual(updated);
    });

    it('keeps the provider status when none is given', async () => {
      await repository.create(charge());
      await repository.updateStatus('ref-1', 'pending', 'PROCESSING');

      const updated = await repository.updateStatus('ref-1', 'failed');

      expect(updated).toMatchObject({ status: 'failed', providerStatus: 'PROCESSING' });
    });

    it('moves updated_at forward', async () => {
      await repository.create(charge());
      await db.pool.query(`UPDATE gateway_transactions SET updated_at = now() - interval '1 hour'`);
      const before = (await repository.findByReference('ref-1'))!.updatedAt;

      const updated = await repository.updateStatus('ref-1', 'success');

      expect(updated.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    });

    it('leaves other transactions untouched', async () => {
      await repository.create(charge({ reference: 'ref-1' }));
      await repository.create(charge({ reference: 'ref-2' }));

      await repository.updateStatus('ref-1', 'success');

      expect((await repository.findByReference('ref-2'))?.status).toBe('pending');
    });

    it('throws for an unknown reference', async () => {
      const unknown = randomUUID();

      await expect(repository.updateStatus(unknown, 'success')).rejects.toThrow(unknown);
    });
  });
});