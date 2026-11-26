import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRedis } from '../src/redis';
import { RedisSession, SESSION_TTL_SECONDS } from '../src/session/redisSession';

// Integration test: needs the compose Redis (docker compose up -d redis).
// Set REDIS_URL to point somewhere else.
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('RedisSession (integration)', () => {
  let redis: Redis;
  let sessions: RedisSession;
  const usedIds: string[] = [];

  const newId = (): string => {
    const id = `test-${randomUUID()}`;
    usedIds.push(id);

    return id;
  };

  beforeAll(async () => {
    redis = createRedis(redisUrl);

    try {
      await redis.ping();
    } catch (error) {
      throw new Error('Cannot reach Redis. Start the compose Redis with: docker compose up -d redis', {
        cause: error,
      });
    }

    sessions = new RedisSession(redis);
  });

  afterEach(async () => {
    if (usedIds.length > 0) {
      await redis.del(...usedIds.splice(0).map((id) => `ussd:session:${id}`));
    }
  });

  afterAll(async () => {
    await redis.quit();
  });

  it('stores and returns the same data', async () => {
    const id = newId();
    const data = {
      step: 'confirm',
      toPhone: '08031234567',
      amountMinor: 500000,
      nested: { note: null, tags: ['a', 'b'] },
    };

    await sessions.set(id, data);

    expect(await sessions.get(id)).toEqual(data);
  });

  it('returns null for a session that does not exist', async () => {
    expect(await sessions.get(newId())).toBeNull();
  });

  it('keeps sessions apart', async () => {
    const first = newId();
    const second = newId();

    await sessions.set(first, { owner: 'first' });
    await sessions.set(second, { owner: 'second' });

    expect(await sessions.get(first)).toEqual({ owner: 'first' });
    expect(await sessions.get(second)).toEqual({ owner: 'second' });
  });

  it('stores the data under ussd:session:{sessionId}', async () => {
    const id = newId();

    await sessions.set(id, { step: 'confirm' });

    expect(JSON.parse((await redis.get(`ussd:session:${id}`)) ?? 'null')).toEqual({ step: 'confirm' });
  });

  it('expires the session after its ttl', async () => {
    const id = newId();

    await sessions.set(id, { step: 'confirm' }, 1);

    expect(await sessions.get(id)).toEqual({ step: 'confirm' });

    await sleep(1200);

    expect(await sessions.get(id)).toBeNull();
  });

  it('defaults to a ttl of 120 seconds', async () => {
    const id = newId();

    await sessions.set(id, { step: 'confirm' });

    const ttl = await redis.ttl(`ussd:session:${id}`);

    expect(SESSION_TTL_SECONDS).toBe(120);
    expect(ttl).toBeGreaterThan(110);
    expect(ttl).toBeLessThanOrEqual(120);
  });

  it('replaces the data and restarts the ttl when a session is set again', async () => {
    const id = newId();

    await sessions.set(id, { step: 'amount' }, 1);
    await sessions.set(id, { step: 'confirm' }, 60);

    await sleep(1200);

    // The first ttl (1 second) would have expired by now. The second set replaced it.
    expect(await sessions.get(id)).toEqual({ step: 'confirm' });
  });

  it('deletes a session', async () => {
    const id = newId();

    await sessions.set(id, { step: 'confirm' });
    await sessions.delete(id);

    expect(await sessions.get(id)).toBeNull();
  });

  it('can delete a session that does not exist', async () => {
    await expect(sessions.delete(newId())).resolves.toBeUndefined();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects the invalid ttl %s and stores nothing',
    async (ttl) => {
      const id = newId();

      await expect(sessions.set(id, { step: 'confirm' }, ttl)).rejects.toThrow(RangeError);

      expect(await sessions.get(id)).toBeNull();
    },
  );

  it.each(['', '   '])('rejects the empty session id "%s"', async (id) => {
    await expect(sessions.set(id, { step: 'confirm' })).rejects.toThrow('A session id is required.');
    await expect(sessions.get(id)).rejects.toThrow('A session id is required.');
    await expect(sessions.delete(id)).rejects.toThrow('A session id is required.');
  });
});