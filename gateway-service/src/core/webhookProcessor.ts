import type { WebhookDetails } from '../adapters/GatewayAdapter';
import type { FundingCreditInput, FundingCreditResult } from '../clients/walletClient';
import type { GatewayTransaction, GatewayTransactionsRepository } from '../gatewayTransactionsRepository';
import type { WebhookEvent, WebhookEventsRepository } from '../webhookEventsRepository';
import type { ProviderRouter } from './router';
import { canTransition } from './status';

// The part of the wallet client the processor needs, so tests can stand in for the wallet.
export interface FundingCrediter {
  creditFunding(input: FundingCreditInput): Promise<FundingCreditResult>;
}

export interface WebhookProcessorDeps {
  events: WebhookEventsRepository;
  transactions: GatewayTransactionsRepository;
  providers: ProviderRouter;
  wallet: FundingCrediter;
}

export type ProcessOutcome =
  | { outcome: 'processed'; transitioned: boolean }
  | { outcome: 'failed'; reason: string }
  | { outcome: 'skipped' };

export const MAX_WEBHOOK_ATTEMPTS = 5;

export class WebhookProcessor {
  constructor(private readonly deps: WebhookProcessorDeps) {}

  // Works through one stored event. `id` is the id of the stored event (webhook_events.id).
  //
  // The event is claimed first, in one step, so it is handled once even if several processors pick
  // it up at the same moment. One that is no longer waiting is skipped. An event that does not fit
  // its charge is marked failed with the reason. One that fits moves the charge to the status the
  // provider reports, but only if that is a valid step, so a late or out-of-order event can never
  // undo a settled charge.
  //
  // When the event says the payment succeeded and the charge is successful, the wallet is credited.
  // The wallet credits a reference only once and says so on a repeat, so asking again is always
  // safe. That is why the credit is keyed on the charge being successful, not on this event being
  // the one that made it so: if the wallet is down the event is marked failed with the error, the
  // charge stays successful, and a later retry still reaches the wallet.
  //
  // An event is marked processed once all of that is done, whether or not the charge changed.
  async process(id: string): Promise<ProcessOutcome> {
    return this.run(id, () => this.deps.events.claim(id));
  }

  // Does the same for an event that failed earlier, if it has attempts left. Everything that was
  // already done stays done: a charge that is already successful is not changed again, and the
  // wallet credits a reference only once, so repeating the credit is safe.
  async retry(id: string, maxAttempts: number = MAX_WEBHOOK_ATTEMPTS): Promise<ProcessOutcome> {
    return this.run(id, () => this.deps.events.claimFailed(id, maxAttempts));
  }

  private async run(id: string, claim: () => Promise<WebhookEvent | null>): Promise<ProcessOutcome> {
    const { events, transactions, wallet } = this.deps;
    const event = await claim();

    if (event === null) {
      if ((await events.findById(id)) === null) {
        throw new Error(`Webhook event ${id} not found`);
      }

      return { outcome: 'skipped' };
    }

    const checked = await this.check(event);

    if ('problem' in checked) {
      await events.markFailed(id, checked.problem);

      return { outcome: 'failed', reason: checked.problem };
    }

    const { charge, details } = checked;
    let current = charge;
    let transitioned = false;

    if (canTransition(charge.status, details.status)) {
      // Null means the charge moved on since it was read, and that move wins.
      const moved = await transactions.transition(charge.reference, charge.status, details.status, details.providerStatus);

      transitioned = moved !== null;
      current = moved ?? (await transactions.findByReference(charge.reference)) ?? charge;
    }

    if (details.status === 'success' && current.status === 'success') {
      try {
        await wallet.creditFunding({
          reference: charge.reference,
          accountId: charge.accountId as string, // checked above: a success event needs an account
          amountMinor: charge.amountMinor,
        });
      } catch (error) {
        const reason = `Wallet credit failed: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;

        await events.markFailed(id, reason);

        return { outcome: 'failed', reason };
      }
    }

    await events.markStatus(id, 'processed');

    return { outcome: 'processed', transitioned };
  }

  // The first thing wrong with the event, or the charge it is about and what it says about it.
  private async check(
    event: WebhookEvent,
  ): Promise<{ problem: string } | { charge: GatewayTransaction; details: WebhookDetails }> {
    const { transactions, providers } = this.deps;

    if (event.reference === null) {
      return { problem: 'The event names no reference' };
    }

    const charge = await transactions.findByReference(event.reference);

    if (charge === null) {
      return { problem: `Unknown reference "${event.reference}"` };
    }

    let details: WebhookDetails;

    try {
      details = providers.get(event.provider).readWebhook(event.rawBody);
    } catch (error) {
      return { problem: `Unreadable event: ${error instanceof Error ? error.message : String(error)}` };
    }

    if (details.amountMinor !== charge.amountMinor) {
      return {
        problem: `Amount mismatch: the event says ${details.amountMinor}, the charge says ${charge.amountMinor}`,
      };
    }

    if (details.currency !== charge.currency) {
      return { problem: `Currency mismatch: the event says ${details.currency}, the charge says ${charge.currency}` };
    }

    // Checked before the charge changes, so a charge can never end up successful with nobody to credit.
    if (details.status === 'success' && charge.accountId === null) {
      return { problem: 'The charge names no account to credit' };
    }

    return { charge, details };
  }
}