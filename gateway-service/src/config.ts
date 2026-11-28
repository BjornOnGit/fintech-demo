export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface Config {
  port: number;
  databaseUrl: string;
  walletUrl: string;
  serviceToken: string;
  webhookSecret: string;
  primaryProvider: string;
}

type Env = Record<string, string | undefined>;

const DEFAULT_PRIMARY_PROVIDER = 'mockpaya';

const REQUIRED = ['PORT', 'DATABASE_URL', 'WALLET_URL', 'SERVICE_TOKEN', 'WEBHOOK_SECRET'] as const;

export function loadConfig(env: Env = process.env): Config {
  const missing = REQUIRED.filter((name) => (env[name] ?? '').trim() === '');

  if (missing.length > 0) {
    throw new ConfigError(`Missing required environment variables: ${missing.join(', ')}`);
  }

  const port = Number(env.PORT);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`PORT must be an integer between 1 and 65535, got "${env.PORT}"`);
  }

  return {
    port,
    databaseUrl: env.DATABASE_URL as string,
    walletUrl: env.WALLET_URL as string,
    serviceToken: env.SERVICE_TOKEN as string,
    webhookSecret: env.WEBHOOK_SECRET as string,
    primaryProvider: (env.PRIMARY_PROVIDER ?? '').trim() || DEFAULT_PRIMARY_PROVIDER,
  };
}