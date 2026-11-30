import express, { Router, type Request, type Response } from 'express';
import type { GatewayAdapter } from '../adapters/GatewayAdapter';
import type { ProviderRouter } from '../core/router';
import { verify } from '../core/signature';
import type { WebhookEventsRepository } from '../webhookEventsRepository';

export interface WebhooksDeps {
  providers: ProviderRouter;
  events: WebhookEventsRepository;
  webhookSecret: string;
}

export function createWebhooksRouter({ providers, events, webhookSecret }: WebhooksDeps): Router {
  const router = Router();

  // The provider signed the exact bytes it sent, so the body is kept as a Buffer, whatever its
  // content type, and is never parsed before the signature is checked.
  router.post('/webhooks/:provider', express.raw({ type: () => true }), async (req: Request, res: Response) => {
    let adapter: GatewayAdapter;

    try {
      adapter = providers.get(String(req.params.provider));
    } catch {
      res.status(404).json({ message: 'Unknown provider.', code: 'unknown_provider' });
      return;
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

    if (!verify(rawBody, req.header('X-Signature'), webhookSecret)) {
      res.status(401).json({ message: 'The signature is missing or invalid.', code: 'invalid_signature' });
      return;
    }

    const text = rawBody.toString('utf8');
    let identity;

    try {
      identity = adapter.parseWebhook(text);
    } catch {
      res.status(400).json({ message: 'The event could not be read.', code: 'invalid_event' });
      return;
    }

    // Keep the event exactly as it arrived and acknowledge at once. Working out what it means
    // happens later, so the provider is never kept waiting. A repeat of an event already stored
    // is acknowledged the same way and changes nothing.
    await events.insertIfNew({
      provider: adapter.name,
      eventId: identity.eventId,
      reference: identity.reference,
      rawBody: text,
      signatureValid: true,
    });

    res.status(200).json({ received: true });
  });

  return router;
}