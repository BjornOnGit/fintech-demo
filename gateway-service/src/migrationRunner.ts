import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';

const MIGRATION_FILE = /^\d+_.+\.sql$/;

// Applies the numbered .sql files in `dir` that are not yet recorded, in numeric order.
// Each file runs in its own transaction together with its tracking row.
// Returns the names of the files applied by this call.
export async function runMigrations(pool: Pool, dir: string): Promise<string[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(dir))
    .filter((name) => MIGRATION_FILE.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const recorded = await pool.query<{ filename: string }>('SELECT filename FROM schema_migrations');
  const alreadyApplied = new Set(recorded.rows.map((row) => row.filename));
  const applied: string[] = [];

  for (const file of files) {
    if (alreadyApplied.has(file)) {
      continue;
    }

    const sql = await readFile(path.join(dir, file), 'utf8');
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');

      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Migration ${file} failed: ${reason}`, { cause: error });
    } finally {
      client.release();
    }

    applied.push(file);
  }

  return applied;
}