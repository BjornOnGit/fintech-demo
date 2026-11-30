import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrationRunner';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

describe('gateway_transactions migration', () => {
  let db: IsolatedDb;

  const insert = (
    reference: string,
    { kind = 'charge', status, amount = 100000, currency = 'NGN' }: { kind?: string; status?: string; amount?: number; currency?: string } = {},
  ) =>
    db.pool.query(
      `INSERT INTO gateway_transactions (reference, provider, kind, amount_minor, currency${status ? ', status' : ''})
       VALUES ($1, 'mockpaya', $2, $3, $4${status ? ', $5' : ''})`,
      status ? [reference, kind, amount, currency, status] : [reference, kind, amount, currency],
    );

  beforeEach(async () => {
    db = await createIsolatedDb();
    await runMigrations(db.pool, migrationsDir);
  });

  afterEach(async () => {
    await db.drop();
  });

  it('creates the table with the expected columns', async () => {
    const result = await db.pool.query<{ column_name: string; data_type: string; is_nullable: string }>(
      `SELECT column_name, data_type, is_nullable
       FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'gateway_transactions'`,
    );

    const columns = Object.fromEntries(
      result.rows.map((row) => [row.column_name, `${row.data_type} ${row.is_nullable === 'YES' ? 'null' : 'not null'}`]),
    );

    expect(columns).toEqual({
      id: 'uuid not null',
      reference: 'text not null',
      provider: 'text not null',
      kind: 'text not null',
      status: 'text not null',
      provider_status: 'text null',
      amount_minor: 'bigint not null',
      currency: 'text not null',
      account_id: 'uuid null',
      created_at: 'timestamp with time zone not null',
      updated_at: 'timestamp with time zone not null',
    });
  });

  it('has a unique index on reference', async () => {
    const result = await db.pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'gateway_transactions'`,
    );

    expect(result.rows.some((row) => /UNIQUE/.test(row.indexdef) && /\(reference\)/.test(row.indexdef))).toBe(true);
  });

  it('rejects a second transaction with the same reference', async () => {
    await insert('ref-1');

    await expect(insert('ref-1')).rejects.toMatchObject({ code: '23505' });

    const count = await db.pool.query('SELECT count(*)::int AS count FROM gateway_transactions');
    expect(count.rows).toEqual([{ count: 1 }]);
  });

  it('fills in a uuid id, status pending and timestamps', async () => {
    await insert('ref-1');

    const result = await db.pool.query(
      'SELECT id, status, provider_status, created_at IS NOT NULL AS has_created, updated_at IS NOT NULL AS has_updated FROM gateway_transactions',
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(result.rows[0]).toMatchObject({
      status: 'pending',
      provider_status: null,
      has_created: true,
      has_updated: true,
    });
  });

  it.each(['charge', 'payout'])('accepts kind %s', async (kind) => {
    await insert(`ref-${kind}`, { kind });
  });

  it('rejects an unknown kind', async () => {
    await expect(insert('ref-1', { kind: 'refund' })).rejects.toMatchObject({ code: '23514' });
  });

  it.each(['pending', 'success', 'failed'])('accepts status %s', async (status) => {
    await insert(`ref-${status}`, { status });
  });

  it('rejects an unknown status', async () => {
    await expect(insert('ref-1', { status: 'reversed' })).rejects.toMatchObject({ code: '23514' });
  });

  it.each([0, -1])('rejects amount_minor %i', async (amount) => {
    await expect(insert('ref-1', { amount })).rejects.toMatchObject({ code: '23514' });
  });

  it('lets a transaction have no account, as rows created before the column do', async () => {
    await insert('ref-1');

    const result = await db.pool.query('SELECT account_id FROM gateway_transactions');
    expect(result.rows).toEqual([{ account_id: null }]);
  });

  it('stores a UUID account and rejects anything else', async () => {
    const accountId = '01a1fe65-dbb5-7ee1-8901-090d393916df';
    const withAccount = (reference: string, value: string) =>
      db.pool.query(
        `INSERT INTO gateway_transactions (reference, provider, kind, amount_minor, currency, account_id)
         VALUES ($1, 'mockpaya', 'charge', 100000, 'NGN', $2)`,
        [reference, value],
      );

    await withAccount('ref-ok', accountId);
    await expect(withAccount('ref-bad', 'not-a-uuid')).rejects.toMatchObject({ code: '22P02' });

    const result = await db.pool.query(`SELECT account_id FROM gateway_transactions WHERE reference = 'ref-ok'`);
    expect(result.rows).toEqual([{ account_id: accountId }]);
  });

  it('requires a currency', async () => {
    await expect(
      db.pool.query(
        `INSERT INTO gateway_transactions (reference, provider, kind, amount_minor) VALUES ('ref-1', 'mockpaya', 'charge', 100000)`,
      ),
    ).rejects.toMatchObject({ code: '23502' });
  });

  it('accepts three-letter uppercase currency codes and rejects anything else', async () => {
    await insert('ref-ngn', { currency: 'NGN' });
    await insert('ref-usd', { currency: 'USD' });

    for (const currency of ['ngn', 'NG', 'NGNN', 'N1N', '']) {
      await expect(insert(`ref-${currency}`, { currency })).rejects.toMatchObject({ code: '23514' });
    }
  });
});

describe('adding currency to existing gateway_transactions rows', () => {
  let db: IsolatedDb;
  let dir: string;

  const apply = async (...names: string[]) => {
    for (const name of names) {
      await copyFile(path.join(migrationsDir, name), path.join(dir, name));
    }

    return runMigrations(db.pool, dir);
  };

  beforeEach(async () => {
    db = await createIsolatedDb();
    dir = await mkdtemp(path.join(tmpdir(), 'gateway-migrations-'));
  });

  afterEach(async () => {
    await db.drop();
    await rm(dir, { recursive: true, force: true });
  });

  it('gives rows created before the migration the currency NGN and leaves no default behind', async () => {
    await apply('001_create_webhook_events.sql', '002_create_gateway_transactions.sql');
    await db.pool.query(
      `INSERT INTO gateway_transactions (reference, provider, kind, amount_minor) VALUES ('old-ref', 'mockpaya', 'charge', 100000)`,
    );

    const applied = await apply('003_add_currency_to_gateway_transactions.sql');

    expect(applied).toEqual(['003_add_currency_to_gateway_transactions.sql']);

    const old = await db.pool.query(`SELECT currency FROM gateway_transactions WHERE reference = 'old-ref'`);
    expect(old.rows).toEqual([{ currency: 'NGN' }]);

    await expect(
      db.pool.query(
        `INSERT INTO gateway_transactions (reference, provider, kind, amount_minor) VALUES ('new-ref', 'mockpaya', 'charge', 100000)`,
      ),
    ).rejects.toMatchObject({ code: '23502' });
  });
});