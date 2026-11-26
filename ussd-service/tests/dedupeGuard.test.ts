import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRedis } from '../src/redis';
import { DedupeGuard } from '../src/session/dedupeGuard';

// Integration test: needs the compose Redis (docker compose up -d redis).
// Set REDIS_URL to point somewhere else.
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('DedupeGuard (integration)', () => {
  let redis: Redis;
  let guard: DedupeGuard;
  const usedKeys: string[] = [];

  const newKey = (): string => {
    const key = `test-${randomUUID()}:confirm`;
    usedKeys.push(key);

    return key;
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

    guard = new DedupeGuard(redis);
  });

  afterEach(async () => {
    if (usedKeys.length > 0) {
      await redis.del(...usedKeys.splice(0).map((key) => `ussd:dedupe:${key}`));
    }
  });

  afterAll(async () => {
    await redis.quit();
  });

  it('returns true for the first caller and false for the second', async () => {
    const key = newKey();

    expect(await guard.acquire(key, 30)).toBe(true);
    expect(await guard.acquire(key, 30)).toBe(false);
    expect(await guard.acquire(key, 30)).toBe(false);
  });

  it('treats different keys independently', async () => {
    expect(await guard.acquire(newKey(), 30)).toBe(true);
    expect(await guard.acquire(newKey(), 30)).toBe(true);
  });

  it('returns true again after the ttl expires', async () => {
    const key = newKey();

    expect(await guard.acquire(key, 1)).toBe(true);
    expect(await guard.acquire(key, 1)).toBe(false);

    await sleep(1200);

    expect(await guard.acquire(key, 1)).toBe(true);
  });

  it('lets exactly one of many simultaneous callers through', async () => {
    const key = newKey();

    const results = await Promise.all(Array.from({ length: 20 }, () => guard.acquire(key, 30)));

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('does not extend the ttl when it refuses a caller', async () => {
    const key = newKey();

    expect(await guard.acquire(key, 1)).toBe(true);
    // A duplicate with a much longer ttl must not keep the marker alive.
    expect(await guard.acquire(key, 60)).toBe(false);

    await sleep(1200);

    expect(await guard.acquire(key, 1)).toBe(true);
  });

  it('stores the marker under ussd:dedupe:{key} with a ttl', async () => {
    const key = newKey();

    await guard.acquire(key, 30);

    const ttl = await redis.ttl(`ussd:dedupe:${key}`);

    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects the invalid ttl %s and stores nothing',
    async (ttl) => {
      const key = newKey();

      await expect(guard.acquire(key, ttl)).rejects.toThrow(RangeError);

      expect(await redis.exists(`ussd:dedupe:${key}`)).toBe(0);
    },
  );

  it.each(['', '   '])('rejects the empty key "%s"', async (key) => {
    await expect(guard.acquire(key, 30)).rejects.toThrow('A dedupe key is required.');
  });
});