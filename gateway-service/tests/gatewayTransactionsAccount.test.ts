import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GatewayTransactionsRepository } from '../src/gatewayTransactionsRepository';
import { runMigrations } from '../src/migrationRunner';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

const ACCOUNT_ID = '01a1fe65-dbb5-7ee1-8901-090d393916df';
const charge = { reference: 'ref-1', provider: 'mockpaya', kind: 'charge' as const, amountMinor: 100000, currency: 'NGN' };

describe('GatewayTransactionsRepository and the account to credit', () => {
  let db: IsolatedDb;
  let repository: GatewayTransactionsRepository;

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

  it('stores the account and returns it when the transaction is read back', async () => {
    const created = await repository.create({ ...charge, accountId: ACCOUNT_ID });

    expect(created.accountId).toBe(ACCOUNT_ID);
    expect((await repository.findByReference('ref-1'))?.accountId).toBe(ACCOUNT_ID);
  });

  it('gives a null account when none is given', async () => {
    const created = await repository.create(charge);

    expect(created.accountId).toBeNull();
  });

  it('gives a null account when null is given', async () => {
    const created = await repository.create({ ...charge, accountId: null });

    expect(created.accountId).toBeNull();
  });

  it('rejects an account that is not a UUID', async () => {
    await expect(repository.create({ ...charge, accountId: 'not-a-uuid' })).rejects.toMatchObject({ code: '22P02' });
  });

  it('keeps the account when the status changes', async () => {
    await repository.create({ ...charge, accountId: ACCOUNT_ID });

    const updated = await repository.updateStatus('ref-1', 'success', 'SUCCESSFUL');
    const moved = await repository.transition('ref-1', 'success', 'failed');

    expect(updated.accountId).toBe(ACCOUNT_ID);
    expect(moved?.accountId).toBe(ACCOUNT_ID);
  });
});