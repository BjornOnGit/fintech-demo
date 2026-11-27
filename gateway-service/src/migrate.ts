import path from 'node:path';
import { createPool } from './db';
import { runMigrations } from './migrationRunner';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl || databaseUrl.trim() === '') {
    console.error('Missing required environment variables: DATABASE_URL');
    process.exit(1);
  }

  const pool = createPool(databaseUrl);

  try {
    const applied = await runMigrations(pool, path.resolve(__dirname, '../migrations'));

    if (applied.length === 0) {
      console.log('No new migrations to apply.');
    }

    for (const file of applied) {
      console.log(`Applied ${file}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});