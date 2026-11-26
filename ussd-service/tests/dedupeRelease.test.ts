import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRedis } from '../src/redis';
import { DedupeGuard } from '../src/session/dedupeGuard';

// Integration test: needs the compose Redis (docker compose up -d redis).
// Set REDIS_URL to point somewhere else.
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

describe('DedupeGuard.release (integration)', () => {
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

  it('lets the same key be claimed again', async () => {
    const key = newKey();

    expect(await guard.acquire(key, 30)).toBe(true);
    expect(await guard.acquire(key, 30)).toBe(false);

    await guard.release(key);

    expect(await guard.acquire(key, 30)).toBe(true);
  });

  it('removes the marker from Redis', async () => {
    const key = newKey();

    await guard.acquire(key, 30);
    await guard.release(key);

    expect(await redis.exists(`ussd:dedupe:${key}`)).toBe(0);
  });

  it('only releases the key it is given', async () => {
    const kept = newKey();
    const released = newKey();

    await guard.acquire(kept, 30);
    await guard.acquire(released, 30);

    await guard.release(released);

    expect(await guard.acquire(kept, 30)).toBe(false);
    expect(await guard.acquire(released, 30)).toBe(true);
  });

  it('does nothing when the key is not claimed', async () => {
    await expect(guard.release(newKey())).resolves.toBeUndefined();
  });

  it.each(['', '   '])('rejects the empty key "%s"', async (key) => {
    await expect(guard.release(key)).rejects.toThrow('A dedupe key is required.');
  });
});