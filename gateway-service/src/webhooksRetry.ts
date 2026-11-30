import { MockPayA } from './adapters/MockPayA';
import { MockPayB } from './adapters/MockPayB';
import { WalletClient } from './clients/walletClient';
import { loadConfig } from './config';
import { ProviderRouter } from './core/router';
import { WebhookProcessor } from './core/webhookProcessor';
import { retryWebhooks } from './core/webhookRetry';
import { createPool } from './db';
import { GatewayTransactionsRepository } from './gatewayTransactionsRepository';
import { WebhookEventsRepository } from './webhookEventsRepository';

async function main(): Promise<void> {
  const config = loadConfig({ PORT: process.env.GATEWAY_PORT, ...process.env });
  const pool = createPool(config.databaseUrl);

  try {
    const events = new WebhookEventsRepository(pool);
    const processor = new WebhookProcessor({
      events,
      transactions: new GatewayTransactionsRepository(pool),
      providers: new ProviderRouter([new MockPayA(), new MockPayB()], config.primaryProvider),
      wallet: new WalletClient({ baseUrl: config.walletUrl, serviceToken: config.serviceToken }),
    });

    const summary = await retryWebhooks({ events, processor, log: console.log });

    console.log(
      `Done: ${summary.processed} processed, ${summary.failed} failed, ${summary.skipped} skipped, ${summary.errors} errors.`,
    );

    if (summary.errors > 0) {
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});