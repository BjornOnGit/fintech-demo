import express, { Router, type Request, type Response } from 'express';
import type { ProviderRouter } from '../core/router';
import { verify } from '../core/signature';
import type { WebhookEventsRepository } from '../webhookEventsRepository';

export interface WebhooksDeps {
  providers: ProviderRouter;
  events: WebhookEventsRepository;
  webhookSecret: string;
}

export function createWebhooksRouter({ providers, webhookSecret }: WebhooksDeps): Router {
  const router = Router();

  // The provider signed the exact bytes it sent, so the body is kept as a Buffer, whatever its
  // content type, and is never parsed before the signature is checked.
  router.post('/webhooks/:provider', express.raw({ type: () => true }), (req: Request, res: Response) => {
    try {
      providers.get(String(req.params.provider));
    } catch {
      res.status(404).json({ message: 'Unknown provider.', code: 'unknown_provider' });
      return;
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

    if (!verify(rawBody, req.header('X-Signature'), webhookSecret)) {
      res.status(401).json({ message: 'The signature is missing or invalid.', code: 'invalid_signature' });
      return;
    }

    // Storing the event comes next.
    res.status(200).json({});
  });

  return router;
}