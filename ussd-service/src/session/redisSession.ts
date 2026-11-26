import type Redis from 'ioredis';

/** Whatever a flow needs to remember between two USSD requests. It must be JSON-serialisable. */
export type SessionData = Record<string, unknown>;

/** How long a session lives when no TTL is given. */
export const SESSION_TTL_SECONDS = 120;

const KEY_PREFIX = 'ussd:session:';

function keyFor(sessionId: string): string {
  // An empty id would make every such caller share the single key "ussd:session:".
  if (sessionId.trim() === '') {
    throw new Error('A session id is required.');
  }

  return `${KEY_PREFIX}${sessionId}`;
}

/**
 * Short-lived USSD session state in Redis, under `ussd:session:{sessionId}`.
 * The state expires on its own, so an abandoned session leaves nothing behind.
 */
export class RedisSession {
  constructor(private readonly redis: Redis) {}

  /**
   * Store the data and (re)start its TTL. Setting an existing session replaces its data.
   * The TTL is in whole seconds and must be positive, so a session can never be stored without expiring.
   */
  async set(sessionId: string, data: SessionData, ttlSeconds: number = SESSION_TTL_SECONDS): Promise<void> {
    const key = keyFor(sessionId);

    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError('The session TTL must be a positive whole number of seconds.');
    }

    await this.redis.set(key, JSON.stringify(data), 'EX', ttlSeconds);
  }

  /** The stored data, or null if the session does not exist or has expired. */
  async get(sessionId: string): Promise<SessionData | null> {
    const raw = await this.redis.get(keyFor(sessionId));

    return raw === null ? null : (JSON.parse(raw) as SessionData);
  }

  async delete(sessionId: string): Promise<void> {
    await this.redis.del(keyFor(sessionId));
  }
}