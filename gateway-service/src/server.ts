import { MockPayA } from './adapters/MockPayA';
import { MockPayB } from './adapters/MockPayB';
import { createApp } from './app';
import { loadConfig, type Config } from './config';
import { ProviderRouter } from './core/router';
import { createPool } from './db';
import { GatewayTransactionsRepository } from './gatewayTransactionsRepository';
import { isMockControlEnabled } from './routes/mockControl';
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

  const port = config.port;
  const pool = createPool(config.databaseUrl);
  const transactions = new GatewayTransactionsRepository(pool);
  const events = new WebhookEventsRepository(pool);

  createApp({
    charges: { providers, transactions },
    webhooks: { providers, events, webhookSecret: config.webhookSecret },
    mockControl: {
      providers,
      transactions,
      webhookSecret: config.webhookSecret,
      enabled: isMockControlEnabled(process.env),
      deliver: async (provider, body, signature) =>
        (
          await fetch(`http://127.0.0.1:${port}/webhooks/${encodeURIComponent(provider)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Signature': signature },
            body,
          })
        ).status,
    },
  }).listen(port, (error?: Error) => {
    if (error) {
      console.error(`gateway-service could not listen on port ${port}: ${error.message}`);
      process.exit(1);
    }

    console.log(`gateway-service listening on port ${port}`);
  });
}

main();