import express, { type Express } from 'express';
import { createChargesRouter, type ChargesDeps } from './routes/charges';
import { createWebhooksRouter, type WebhooksDeps } from './routes/webhooks';

export interface AppDeps {
  charges?: ChargesDeps;
  webhooks?: WebhooksDeps;
}

export function createApp(deps: AppDeps = {}): Express {
  const app = express();

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  if (deps.charges) {
    app.use(createChargesRouter(deps.charges));
  }

  if (deps.webhooks) {
    app.use(createWebhooksRouter(deps.webhooks));
  }

  return app;
}