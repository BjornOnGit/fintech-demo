import type { Pool } from 'pg';

export type WebhookEventStatus = 'received' | 'processing' | 'processed' | 'failed';

export interface NewWebhookEvent {
  provider: string;
  eventId: string;
  reference?: string | null;
  rawBody: string;
  signatureValid: boolean;
}

export interface WebhookEvent {
  id: string;
  provider: string;
  eventId: string;
  reference: string | null;
  rawBody: string;
  signatureValid: boolean;
  status: WebhookEventStatus;
  failureReason: string | null;
  attempts: number;
  createdAt: Date;
  updatedAt: Date;
}

interface WebhookEventRow {
  id: string;
  provider: string;
  event_id: string;
  reference: string | null;
  raw_body: string;
  signature_valid: boolean;
  status: WebhookEventStatus;
  failure_reason: string | null;
  attempts: number;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS =
  'id, provider, event_id, reference, raw_body, signature_valid, status, failure_reason, attempts, created_at, updated_at';

function toEvent(row: WebhookEventRow): WebhookEvent {
  return {
    id: row.id,
    provider: row.provider,
    eventId: row.event_id,
    reference: row.reference,
    rawBody: row.raw_body,
    signatureValid: row.signature_valid,
    status: row.status,
    failureReason: row.failure_reason,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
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

  // Looks an event up by its own id (webhook_events.id), not the provider's event id.
  async findById(id: string): Promise<WebhookEvent | null> {
    const result = await this.pool.query<WebhookEventRow>(`SELECT ${COLUMNS} FROM webhook_events WHERE id = $1`, [id]);

    return result.rows.length === 0 ? null : toEvent(result.rows[0]);
  }

  // Takes an event that is waiting (`received`) for processing, in one statement, so two
  // processors can never both get it. Counts the attempt. Returns the event as it now is, or null
  // when it is not waiting any more or does not exist.
  async claim(id: string): Promise<WebhookEvent | null> {
    const result = await this.pool.query<WebhookEventRow>(
      `UPDATE webhook_events
       SET status = 'processing', attempts = attempts + 1, updated_at = now()
       WHERE id = $1 AND status = 'received'
       RETURNING ${COLUMNS}`,
      [id],
    );

    return result.rows.length === 0 ? null : toEvent(result.rows[0]);
  }

  // Takes a failed event that still has attempts left, in one statement, so two retries can never
  // both get it. Counts the attempt and clears the old reason (a new one is stored if it fails
  // again). Returns the event as it now is, or null when it is not failed, has used up its
  // attempts, or does not exist.
  async claimFailed(id: string, maxAttempts: number): Promise<WebhookEvent | null> {
    const result = await this.pool.query<WebhookEventRow>(
      `UPDATE webhook_events
       SET status = 'processing', attempts = attempts + 1, failure_reason = NULL, updated_at = now()
       WHERE id = $1 AND status = 'failed' AND attempts < $2
       RETURNING ${COLUMNS}`,
      [id, maxAttempts],
    );

    return result.rows.length === 0 ? null : toEvent(result.rows[0]);
  }

  // The events that still need work, oldest first: those never processed, and failed ones that
  // have attempts left.
  async findWaiting(maxAttempts: number): Promise<{ id: string; status: 'received' | 'failed' }[]> {
    const result = await this.pool.query<{ id: string; status: 'received' | 'failed' }>(
      `SELECT id, status FROM webhook_events
       WHERE status = 'received' OR (status = 'failed' AND attempts < $1)
       ORDER BY created_at, id`,
      [maxAttempts],
    );

    return result.rows;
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

  // Marks an event failed and keeps the reason, so it can be looked at later.
  async markFailed(id: string, reason: string): Promise<void> {
    const result = await this.pool.query(
      `UPDATE webhook_events SET status = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1`,
      [id, reason],
    );

    if (result.rowCount !== 1) {
      throw new Error(`Webhook event ${id} not found`);
    }
  }
}