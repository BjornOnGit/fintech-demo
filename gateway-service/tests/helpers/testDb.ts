import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Pool } from 'pg';

export function testDatabaseUrl(): string {
  if (!process.env.DATABASE_URL) {
    try {
      process.loadEnvFile(path.resolve(__dirname, '../../../.env'));
    } catch {
      // Reported below if DATABASE_URL is still missing.
    }
  }

  const url = process.env.DATABASE_URL;

  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. Add it to the root .env and start Postgres with: docker compose up -d postgres',
    );
  }

  return url;
}

export interface IsolatedDb {
  pool: Pool;
  schema: string;
  drop(): Promise<void>;
}

// Each test gets its own schema inside the gateway database, so tests never touch real tables.
export async function createIsolatedDb(): Promise<IsolatedDb> {
  const url = testDatabaseUrl();
  const schema = `test_${randomUUID().replace(/-/g, '_')}`;
  const admin = new Pool({ connectionString: url, max: 1 });

  await admin.query(`CREATE SCHEMA ${schema}`);

  const pool = new Pool({ connectionString: url, options: `-c search_path=${schema}` });

  return {
    pool,
    schema,
    async drop() {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}