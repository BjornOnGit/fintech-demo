import type { Pool } from 'pg';

export type WebhookEventStatus = 'received' | 'processing' | 'processed' | 'failed';

export interface NewWebhookEvent {
  provider: string;
  eventId: string;
  reference?: string | null;
  rawBody: string;
  signatureValid: boolean;
}

export class WebhookEventsRepository {
  constructor(private readonly pool: Pool) {}

  // Stores the raw event as `received`. Returns false, and stores nothing, when an event with the
  // same provider and event id already exists. The database decides, so simultaneous deliveries
  // of the same event produce exactly one row and one `true`.
  async insertIfNew(event: NewWebhookEvent): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO webhook_events (provider, event_id, reference, raw_body, signature_valid)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider, event_id) DO NOTHING`,
      [event.provider, event.eventId, event.reference ?? null, event.rawBody, event.signatureValid],
    );

    return result.rowCount === 1;
  }

  async markStatus(id: string, status: WebhookEventStatus): Promise<void> {
    const result = await this.pool.query('UPDATE webhook_events SET status = $2, updated_at = now() WHERE id = $1', [
      id,
      status,
    ]);

    if (result.rowCount !== 1) {
      throw new Error(`Webhook event ${id} not found`);
    }
  }
}