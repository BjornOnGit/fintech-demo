import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrationRunner';
import { createIsolatedDb, type IsolatedDb } from './helpers/testDb';

describe('runMigrations', () => {
  let db: IsolatedDb;
  let dir: string;

  const addFile = (name: string, sql: string) => writeFile(path.join(dir, name), sql);

  beforeEach(async () => {
    db = await createIsolatedDb();
    dir = await mkdtemp(path.join(tmpdir(), 'gateway-migrations-'));
  });

  afterEach(async () => {
    await db.drop();
    await rm(dir, { recursive: true, force: true });
  });

  it('applies numbered files in numeric order and records them', async () => {
    await addFile('10_add_ten.sql', 'INSERT INTO log (n) VALUES (10);');
    await addFile('2_add_two.sql', 'INSERT INTO log (n) VALUES (2);');
    await addFile('1_create_log.sql', 'CREATE TABLE log (n integer NOT NULL);');

    const applied = await runMigrations(db.pool, dir);

    expect(applied).toEqual(['1_create_log.sql', '2_add_two.sql', '10_add_ten.sql']);

    const log = await db.pool.query('SELECT n FROM log ORDER BY n');
    expect(log.rows).toEqual([{ n: 2 }, { n: 10 }]);

    const tracked = await db.pool.query('SELECT filename FROM schema_migrations');
    expect(tracked.rows.map((row) => row.filename).sort()).toEqual([...applied].sort());
  });

  it('applies nothing the second time', async () => {
    await addFile('1_create_log.sql', 'CREATE TABLE log (n integer NOT NULL);');
    await addFile('2_add_two.sql', 'INSERT INTO log (n) VALUES (2);');

    await runMigrations(db.pool, dir);
    const second = await runMigrations(db.pool, dir);

    expect(second).toEqual([]);

    const log = await db.pool.query('SELECT n FROM log');
    expect(log.rows).toEqual([{ n: 2 }]);
  });

  it('applies only files added since the last run', async () => {
    await addFile('1_create_log.sql', 'CREATE TABLE log (n integer NOT NULL);');
    await runMigrations(db.pool, dir);

    await addFile('2_add_two.sql', 'INSERT INTO log (n) VALUES (2);');
    const second = await runMigrations(db.pool, dir);

    expect(second).toEqual(['2_add_two.sql']);
  });

  it('ignores files that are not numbered .sql files', async () => {
    await addFile('1_create_log.sql', 'CREATE TABLE log (n integer NOT NULL);');
    await addFile('README.md', 'notes');
    await addFile('.gitkeep', '');
    await addFile('abc.sql', 'THIS IS NOT VALID SQL;');
    await addFile('2_notes.txt', 'notes');

    expect(await runMigrations(db.pool, dir)).toEqual(['1_create_log.sql']);
  });

  it('works on an empty directory', async () => {
    expect(await runMigrations(db.pool, dir)).toEqual([]);

    const tracked = await db.pool.query('SELECT count(*)::int AS count FROM schema_migrations');
    expect(tracked.rows).toEqual([{ count: 0 }]);
  });

  it('rolls back a failing file, does not record it and stops before later files', async () => {
    await addFile('1_create_log.sql', 'CREATE TABLE log (n integer NOT NULL);');
    await addFile('2_broken.sql', 'CREATE TABLE half_done (x integer); SELECT * FROM table_that_does_not_exist;');
    await addFile('3_add_three.sql', 'INSERT INTO log (n) VALUES (3);');

    await expect(runMigrations(db.pool, dir)).rejects.toThrow('2_broken.sql');

    const halfDone = await db.pool.query("SELECT to_regclass('half_done') AS name");
    expect(halfDone.rows).toEqual([{ name: null }]);

    const tracked = await db.pool.query('SELECT filename FROM schema_migrations');
    expect(tracked.rows.map((row) => row.filename)).toEqual(['1_create_log.sql']);

    const log = await db.pool.query('SELECT n FROM log');
    expect(log.rows).toEqual([]);
  });
});