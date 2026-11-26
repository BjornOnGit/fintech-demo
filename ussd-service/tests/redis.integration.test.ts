import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRedis } from '../src/redis';

// Integration test: needs the compose Redis (docker compose up -d redis).
// Set REDIS_URL to point somewhere else.
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

describe('createRedis (integration)', () => {
  let redis: Redis;
  const usedKeys: string[] = [];

  const newKey = (): string => {
    const key = `ussd-test:${randomUUID()}`;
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
  });

  afterEach(async () => {
    if (usedKeys.length > 0) {
      await redis.del(...usedKeys.splice(0));
    }
  });

  afterAll(async () => {
    await redis.quit();
  });

  it('answers a ping', async () => {
    expect(await redis.ping()).toBe('PONG');
  });

  it('sets and reads a key', async () => {
    const key = newKey();

    await redis.set(key, 'hello');

    expect(await redis.get(key)).toBe('hello');
  });

  it('returns null for a key that does not exist', async () => {
    expect(await redis.get(newKey())).toBeNull();
  });

  it('stores a key with a ttl', async () => {
    const key = newKey();

    await redis.set(key, 'short-lived', 'EX', 1);

    expect(await redis.get(key)).toBe('short-lived');
    expect(await redis.ttl(key)).toBeGreaterThan(0);
  });
});