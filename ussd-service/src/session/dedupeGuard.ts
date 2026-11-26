import type Redis from 'ioredis';

const KEY_PREFIX = 'ussd:dedupe:';

/**
 * Lets only the first of several identical USSD callbacks do the work.
 * Markers live under `ussd:dedupe:{key}` and expire on their own.
 */
export class DedupeGuard {
  constructor(private readonly redis: Redis) {}

  /**
   * Try to claim `key` for `ttlSeconds`. Returns true for the first caller and false for
   * everyone else until the marker expires. The check and the claim are one atomic Redis
   * command (SET ... NX), so two simultaneous callers can never both get true.
   * A refused caller does not change the marker or its TTL.
   */
  async acquire(key: string, ttlSeconds: number): Promise<boolean> {
    // An empty key would make every such caller share the single marker "ussd:dedupe:".
    if (key.trim() === '') {
      throw new Error('A dedupe key is required.');
    }

    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError('The dedupe TTL must be a positive whole number of seconds.');
    }

    const result = await this.redis.set(`${KEY_PREFIX}${key}`, '1', 'EX', ttlSeconds, 'NX');

    return result === 'OK';
  }

  /**
   * Give a claimed key back, so that it can be claimed again. Does nothing if it is not claimed.
   * Use it when the work behind the claim did not happen, so that a retry is allowed to run.
   */
  async release(key: string): Promise<void> {
    if (key.trim() === '') {
      throw new Error('A dedupe key is required.');
    }

    await this.redis.del(`${KEY_PREFIX}${key}`);
  }
}