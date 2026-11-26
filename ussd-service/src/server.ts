import { createApp } from './app';
import { WalletClient } from './clients/walletClient';
import { ConfigError, loadConfig, type Config } from './config';
import { createRedis } from './redis';
import { DedupeGuard } from './session/dedupeGuard';
import { RedisSession } from './session/redisSession';

function main(): void {
  let config: Config;

  try {
    // The shared root .env names this service's port USSD_PORT, while the loader reads PORT.
    // An explicit PORT in the environment still wins.
    config = loadConfig({ PORT: process.env.USSD_PORT, ...process.env });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }

    throw error;
  }

  const wallet = new WalletClient({ baseUrl: config.walletUrl, serviceToken: config.serviceToken });
  const redis = createRedis(config.redisUrl);
  const dedupe = new DedupeGuard(redis);
  const sessions = new RedisSession(redis);

  createApp({ wallet, transfers: { wallet, dedupe, sessions } }).listen(config.port, (error?: Error) => {
    if (error) {
      console.error(`ussd-service could not listen on port ${config.port}: ${error.message}`);
      process.exit(1);
    }

    console.log(`ussd-service listening on port ${config.port}`);
  });
}

main();