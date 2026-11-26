import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';

const valid = {
  PORT: '3001',
  REDIS_URL: 'redis://localhost:6379',
  WALLET_URL: 'http://localhost:8000',
  SERVICE_TOKEN: 'secret-token',
};

/** Run loadConfig and return the ConfigError it throws. Fails the test if it does not throw. */
function failureFor(env: NodeJS.ProcessEnv): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }

  throw new Error('Expected loadConfig to throw, but it returned a config.');
}

describe('loadConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns the parsed configuration', () => {
    expect(loadConfig(valid)).toEqual({
      port: 3001,
      redisUrl: 'redis://localhost:6379',
      walletUrl: 'http://localhost:8000',
      serviceToken: 'secret-token',
    });
  });

  it('reads process.env by default', () => {
    for (const [name, value] of Object.entries(valid)) {
      vi.stubEnv(name, value);
    }

    expect(loadConfig().port).toBe(3001);
  });

  it.each(['http://localhost:8000/', 'http://localhost:8000///'])(
    'removes trailing slashes from the wallet url (%s)',
    (walletUrl) => {
      expect(loadConfig({ ...valid, WALLET_URL: walletUrl }).walletUrl).toBe('http://localhost:8000');
    },
  );

  it('accepts rediss and https urls', () => {
    const config = loadConfig({
      ...valid,
      REDIS_URL: 'rediss://user:pass@redis.example.com:6380/1',
      WALLET_URL: 'https://wallet.example.com',
    });

    expect(config.redisUrl).toBe('rediss://user:pass@redis.example.com:6380/1');
    expect(config.walletUrl).toBe('https://wallet.example.com');
  });

  it.each(['PORT', 'REDIS_URL', 'WALLET_URL', 'SERVICE_TOKEN'])(
    'throws a clear error when %s is missing',
    (name) => {
      const env: NodeJS.ProcessEnv = { ...valid };
      delete env[name];

      expect(() => loadConfig(env)).toThrow(ConfigError);
      expect(() => loadConfig(env)).toThrow(`${name} is required but missing or empty`);
    },
  );

  it('reports every problem at once', () => {
    const error = failureFor({});

    expect(error.problems).toHaveLength(4);
    for (const name of ['PORT', 'REDIS_URL', 'WALLET_URL', 'SERVICE_TOKEN']) {
      expect(error.message).toContain(name);
    }
  });

  it('treats empty and whitespace-only values as missing', () => {
    const error = failureFor({ ...valid, PORT: '', SERVICE_TOKEN: '   ' });

    expect(error.problems).toEqual([
      'PORT is required but missing or empty',
      'SERVICE_TOKEN is required but missing or empty',
    ]);
  });

  it.each(['abc', '3001.5', '0', '65536', '-1', '30 01', '3001abc'])(
    'rejects the invalid port "%s"',
    (port) => {
      expect(failureFor({ ...valid, PORT: port }).message).toContain(
        'PORT must be an integer between 1 and 65535',
      );
    },
  );

  it.each(['localhost:6379', 'http://localhost:6379', 'not a url'])(
    'rejects the invalid redis url "%s"',
    (redisUrl) => {
      expect(failureFor({ ...valid, REDIS_URL: redisUrl }).message).toContain(
        'REDIS_URL must be a valid redis:// or rediss:// URL',
      );
    },
  );

  it.each(['localhost:8000', 'ftp://localhost', 'not a url'])(
    'rejects the invalid wallet url "%s"',
    (walletUrl) => {
      expect(failureFor({ ...valid, WALLET_URL: walletUrl }).message).toContain(
        'WALLET_URL must be a valid http:// or https:// URL',
      );
    },
  );

  it('never puts secret values in the error message', () => {
    const error = failureFor({
      PORT: 'abc',
      REDIS_URL: 'http://:hunter2@localhost:6379',
      WALLET_URL: 'ftp://svc:topsecret@localhost',
      SERVICE_TOKEN: 'tok-abc-123',
    });

    expect(error.message).not.toContain('hunter2');
    expect(error.message).not.toContain('topsecret');
    expect(error.message).not.toContain('tok-abc-123');
  });
});