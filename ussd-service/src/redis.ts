import Redis from 'ioredis';

/**
 * Create a Redis client from a REDIS_URL. The service creates one at startup and shares it
 * with everything that needs Redis (sessions, the dedupe guard).
 *
 * Commands fail fast when Redis is unreachable instead of waiting in a queue for a long
 * time, because a USSD request only has a few seconds to answer.
 */
export function createRedis(redisUrl: string): Redis {
  const client = new Redis(redisUrl, {
    connectTimeout: 5_000,
    maxRetriesPerRequest: 1,
  });

  // Without a listener, ioredis prints every connection error as an "Unhandled error event".
  client.on('error', (error) => {
    console.error(`[redis] ${error.message}`);
  });

  return client;
}