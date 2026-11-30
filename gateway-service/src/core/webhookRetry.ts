import type { WebhookEventsRepository } from '../webhookEventsRepository';
import { MAX_WEBHOOK_ATTEMPTS, type WebhookProcessor } from './webhookProcessor';

export interface RetrySummary {
  processed: number;
  failed: number;
  skipped: number;
  errors: number;
}

export interface RetryDeps {
  events: Pick<WebhookEventsRepository, 'findWaiting'>;
  processor: Pick<WebhookProcessor, 'process' | 'retry'>;
  maxAttempts?: number;
  log?: (line: string) => void;
}

// Works through every event that still needs it: events never processed, and failed ones that have
// attempts left. One event that blows up is counted and reported, and does not stop the others.
export async function retryWebhooks({
  events,
  processor,
  maxAttempts = MAX_WEBHOOK_ATTEMPTS,
  log = () => undefined,
}: RetryDeps): Promise<RetrySummary> {
  const summary: RetrySummary = { processed: 0, failed: 0, skipped: 0, errors: 0 };

  for (const { id, status } of await events.findWaiting(maxAttempts)) {
    try {
      const result = status === 'received' ? await processor.process(id) : await processor.retry(id, maxAttempts);

      summary[result.outcome] += 1;
      log(`${id}: ${result.outcome}${result.outcome === 'failed' ? ` (${result.reason})` : ''}`);
    } catch (error) {
      summary.errors += 1;
      log(`${id}: error (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  return summary;
}