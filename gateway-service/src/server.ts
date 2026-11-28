import { MockPayA } from './adapters/MockPayA';
import { MockPayB } from './adapters/MockPayB';
import { createApp } from './app';
import { ConfigError, loadConfig, type Config } from './config';
import { ProviderRouter } from './core/router';
import { createPool } from './db';
import { GatewayTransactionsRepository } from './gatewayTransactionsRepository';
import { WebhookEventsRepository } from './webhookEventsRepository';

function main(): void {
  let config: Config;
  let providers: ProviderRouter;

  try {
    // The shared root .env names this service's port GATEWAY_PORT, while the loader reads PORT.
    // An explicit PORT in the environment still wins.
    config = loadConfig({ PORT: process.env.GATEWAY_PORT, ...process.env });
    providers = new ProviderRouter([new MockPayA(), new MockPayB()], config.primaryProvider);
  } catch (error) {
    if (error instanceof Error) {
      console.error(error.message);
      process.exit(1);
    }

    throw error;
  }

  const pool = createPool(config.databaseUrl);
  const transactions = new GatewayTransactionsRepository(pool);
  const events = new WebhookEventsRepository(pool);

  createApp({
    charges: { providers, transactions },
    webhooks: { providers, events, webhookSecret: config.webhookSecret },
  }).listen(config.port, (error?: Error) => {
    if (error) {
      console.error(`gateway-service could not listen on port ${config.port}: ${error.message}`);
      process.exit(1);
    }

    console.log(`gateway-service listening on port ${config.port}`);
  });
}

main();