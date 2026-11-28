import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';

const validEnv = {
  PORT: '3002',
  DATABASE_URL: 'postgres://postgres:secret@localhost:5432/gateway',
  WALLET_URL: 'http://localhost:8000',
  SERVICE_TOKEN: 'service-token',
  WEBHOOK_SECRET: 'webhook-secret',
};

describe('loadConfig', () => {
  it('reads every variable into a typed config', () => {
    expect(loadConfig(validEnv)).toEqual({
      port: 3002,
      databaseUrl: validEnv.DATABASE_URL,
      walletUrl: validEnv.WALLET_URL,
      serviceToken: validEnv.SERVICE_TOKEN,
      webhookSecret: validEnv.WEBHOOK_SECRET,
      primaryProvider: 'mockpaya',
    });
  });

  it('uses PRIMARY_PROVIDER when it is set', () => {
    expect(loadConfig({ ...validEnv, PRIMARY_PROVIDER: ' mockpayb ' }).primaryProvider).toBe('mockpayb');
  });

  it('falls back to mockpaya when PRIMARY_PROVIDER is missing or blank', () => {
    expect(loadConfig(validEnv).primaryProvider).toBe('mockpaya');
    expect(loadConfig({ ...validEnv, PRIMARY_PROVIDER: '  ' }).primaryProvider).toBe('mockpaya');
  });

  it.each(Object.keys(validEnv))('throws a ConfigError naming %s when it is missing', (name) => {
    const env: Record<string, string | undefined> = { ...validEnv };
    delete env[name];

    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(name);
  });

  it('treats an empty or blank value as missing', () => {
    expect(() => loadConfig({ ...validEnv, WEBHOOK_SECRET: '' })).toThrow('WEBHOOK_SECRET');
    expect(() => loadConfig({ ...validEnv, SERVICE_TOKEN: '   ' })).toThrow('SERVICE_TOKEN');
  });

  it('lists every missing variable in one error', () => {
    expect(() => loadConfig({})).toThrow(
      'Missing required environment variables: PORT, DATABASE_URL, WALLET_URL, SERVICE_TOKEN, WEBHOOK_SECRET',
    );
  });

  it.each(['abc', '0', '70000', '3002.5', '-1'])('rejects PORT=%s', (port) => {
    expect(() => loadConfig({ ...validEnv, PORT: port })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validEnv, PORT: port })).toThrow('PORT');
  });
});