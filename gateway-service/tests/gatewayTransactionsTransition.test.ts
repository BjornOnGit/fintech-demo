import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GatewayTransactionsRepository } from '../src/gatewayTransactionsRepository';
import { runMigrations } from '../src/migrationRunner';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

describe('GatewayTransactionsRepository.transition', () => {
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
    await repository.create({ reference: 'ref-1', provider: 'mockpaya', kind: 'charge', amountMinor: 100000, currency: 'NGN' });
  });

  it('moves a transaction that is in the expected status and returns it', async () => {
    const moved = await repository.transition('ref-1', 'pending', 'success', 'SUCCESSFUL');

    expect(moved).toMatchObject({ reference: 'ref-1', status: 'success', providerStatus: 'SUCCESSFUL' });
    expect(await repository.findByReference('ref-1')).toEqual(moved);
  });

  it('keeps the provider status when none is given', async () => {
    await repository.updateStatus('ref-1', 'pending', 'PROCESSING');

    const moved = await repository.transition('ref-1', 'pending', 'failed');

    expect(moved).toMatchObject({ status: 'failed', providerStatus: 'PROCESSING' });
  });

  it('returns null and changes nothing when the transaction is no longer in the expected status', async () => {
    await repository.updateStatus('ref-1', 'failed', 'FAILED');

    expect(await repository.transition('ref-1', 'pending', 'success', 'SUCCESSFUL')).toBeNull();
    expect(await repository.findByReference('ref-1')).toMatchObject({ status: 'failed', providerStatus: 'FAILED' });
  });

  it('returns null for an unknown reference', async () => {
    expect(await repository.transition('nope', 'pending', 'success')).toBeNull();
  });

  it('moves updated_at forward', async () => {
    await db.pool.query(`UPDATE gateway_transactions SET updated_at = now() - interval '1 hour'`);
    const before = (await repository.findByReference('ref-1'))!.updatedAt;

    const moved = await repository.transition('ref-1', 'pending', 'success');

    expect(moved!.updatedAt.getTime()).toBeGreaterThan(before.getTime());
  });

  it('lets exactly one of several simultaneous transitions win', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => repository.transition('ref-1', 'pending', 'success', 'SUCCESSFUL')),
    );

    expect(results.filter((result) => result !== null)).toHaveLength(1);
    expect((await repository.findByReference('ref-1'))?.status).toBe('success');
  });
});