export interface Config {
  port: number;
  redisUrl: string;
  walletUrl: string;
  serviceToken: string;
}

/**
 * Thrown when the environment is not usable. The message lists every problem and names
 * the variables involved, but never prints their values (they can hold secrets).
 */
export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Invalid configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

function isValidPort(value: string): boolean {
  return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;
}

function hasProtocol(value: string, protocols: string[]): boolean {
  try {
    return protocols.includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * Read and validate the environment. Throws a ConfigError listing every problem at once.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];

  const read = (name: string): string => {
    const value = env[name]?.trim() ?? '';

    if (value === '') {
      problems.push(`${name} is required but missing or empty`);
    }

    return value;
  };

  const port = read('PORT');
  const redisUrl = read('REDIS_URL');
  const walletUrl = read('WALLET_URL');
  const serviceToken = read('SERVICE_TOKEN');

  // Only check the format of values that are present.
  if (port !== '' && !isValidPort(port)) {
    problems.push('PORT must be an integer between 1 and 65535');
  }

  if (redisUrl !== '' && !hasProtocol(redisUrl, ['redis:', 'rediss:'])) {
    problems.push('REDIS_URL must be a valid redis:// or rediss:// URL');
  }

  if (walletUrl !== '' && !hasProtocol(walletUrl, ['http:', 'https:'])) {
    problems.push('WALLET_URL must be a valid http:// or https:// URL');
  }

  if (problems.length > 0) {
    throw new ConfigError(problems);
  }

  return {
    port: Number(port),
    redisUrl,
    // No trailing slash, so callers can append paths like `${walletUrl}/api/...`.
    walletUrl: walletUrl.replace(/\/+$/, ''),
    serviceToken,
  };
}