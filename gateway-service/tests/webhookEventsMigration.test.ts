import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrationRunner';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

const migrationsDir = path.resolve(__dirname, '../migrations');

describe('webhook_events migration', () => {
  let db: IsolatedDb;

  const insert = (provider: string, eventId: string, status?: string) =>
    db.pool.query(
      `INSERT INTO webhook_events (provider, event_id, raw_body, signature_valid${status ? ', status' : ''})
       VALUES ($1, $2, '{}', true${status ? ', $3' : ''})`,
      status ? [provider, eventId, status] : [provider, eventId],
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
       WHERE table_schema = current_schema() AND table_name = 'webhook_events'`,
    );

    const columns = Object.fromEntries(
      result.rows.map((row) => [row.column_name, `${row.data_type} ${row.is_nullable === 'YES' ? 'null' : 'not null'}`]),
    );

    expect(columns).toEqual({
      id: 'uuid not null',
      provider: 'text not null',
      event_id: 'text not null',
      reference: 'text null',
      raw_body: 'text not null',
      signature_valid: 'boolean not null',
      status: 'text not null',
      failure_reason: 'text null',
      attempts: 'integer not null',
      created_at: 'timestamp with time zone not null',
      updated_at: 'timestamp with time zone not null',
    });
  });

  it('has a unique index on (provider, event_id)', async () => {
    const result = await db.pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'webhook_events'`,
    );

    expect(result.rows.some((row) => /UNIQUE/.test(row.indexdef) && /\(provider, event_id\)/.test(row.indexdef))).toBe(
      true,
    );
  });

  it('rejects a second event with the same provider and event_id', async () => {
    await insert('mockpaya', 'evt-1');

    await expect(insert('mockpaya', 'evt-1')).rejects.toMatchObject({ code: '23505' });

    const count = await db.pool.query('SELECT count(*)::int AS count FROM webhook_events');
    expect(count.rows).toEqual([{ count: 1 }]);
  });

  it('allows the same event_id from a different provider', async () => {
    await insert('mockpaya', 'evt-1');
    await insert('mockpayb', 'evt-1');

    const count = await db.pool.query('SELECT count(*)::int AS count FROM webhook_events');
    expect(count.rows).toEqual([{ count: 2 }]);
  });

  it('fills in a uuid id, status received, zero attempts and timestamps', async () => {
    await insert('mockpaya', 'evt-1');

    const result = await db.pool.query(
      'SELECT id, status, attempts, reference, created_at IS NOT NULL AS has_created, updated_at IS NOT NULL AS has_updated FROM webhook_events',
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(result.rows[0]).toMatchObject({
      status: 'received',
      attempts: 0,
      reference: null,
      has_created: true,
      has_updated: true,
    });
  });

  it.each(['received', 'processing', 'processed', 'failed'])('accepts status %s', async (status) => {
    await insert('mockpaya', `evt-${status}`, status);
  });

  it('rejects an unknown status', async () => {
    await expect(insert('mockpaya', 'evt-1', 'done')).rejects.toMatchObject({ code: '23514' });
  });

  it('stores the raw body exactly as received', async () => {
    const raw = '{"b":1,  "a":2}\n';

    await db.pool.query(
      `INSERT INTO webhook_events (provider, event_id, raw_body, signature_valid) VALUES ('mockpaya', 'evt-1', $1, false)`,
      [raw],
    );

    const result = await db.pool.query('SELECT raw_body, signature_valid FROM webhook_events');
    expect(result.rows).toEqual([{ raw_body: raw, signature_valid: false }]);
  });

  it('stores an optional failure reason', async () => {
    await insert('mockpaya', 'evt-1');

    const before = await db.pool.query('SELECT failure_reason FROM webhook_events');
    expect(before.rows).toEqual([{ failure_reason: null }]);

    await db.pool.query(`UPDATE webhook_events SET status = 'failed', failure_reason = 'unknown reason'`);

    const after = await db.pool.query('SELECT status, failure_reason FROM webhook_events');
    expect(after.rows).toEqual([{ status: 'failed', failure_reason: 'unknown reason' }]);
  });
});