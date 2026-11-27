import { describe, expect, it } from 'vitest';
import { createPool } from '../src/db';
import { testDatabaseUrl } from './helpers/testDb';

describe('createPool', () => {
  it('returns a pool that can query the database', async () => {
    const pool = createPool(testDatabaseUrl());

    try {
      const result = await pool.query('SELECT 1 AS one');

      expect(result.rows).toEqual([{ one: 1 }]);
    } finally {
      await pool.end();
    }
  });
});