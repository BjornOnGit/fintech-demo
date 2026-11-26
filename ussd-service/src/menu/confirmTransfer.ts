import { WalletNetworkError, WalletRequestError, WalletTimeoutError, type WalletClient } from '../clients/walletClient';
import { normalizePhone } from '../phone';
import type { DedupeGuard } from '../session/dedupeGuard';
import { SESSION_TTL_SECONDS, type RedisSession } from '../session/redisSession';

/** What confirming a transfer needs from the outside world. */
export interface TransferDependencies {
  wallet: Pick<WalletClient, 'getAccountByOwner' | 'transfer'>;
  dedupe: Pick<DedupeGuard, 'acquire' | 'release'>;
  sessions: Pick<RedisSession, 'get' | 'set'>;
}

const INSUFFICIENT_FUNDS = 'END Insufficient funds';
const UNAVAILABLE = 'END Service unavailable, try again';

/**
 * A timeout is not the same as an unreachable wallet: the request did go out, so the transfer may
 * have been made. Telling the customer to simply try again could send the money twice, because a
 * fresh session gets a fresh reference.
 */
const STATUS_UNKNOWN = 'END Transfer status unknown. Check your balance before trying again';

function logProblem(what: string, error: unknown): void {
  // Only the message is logged, so the customer's phone number stays out of the logs.
  console.error(`[ussd] ${what}: ${error instanceof Error ? error.message : 'unknown error'}`);
}

/** Keep the answer that was given, so a repeated callback can be given the same one. */
async function rememberAnswer(sessions: TransferDependencies['sessions'], key: string, response: string) {
  try {
    await sessions.set(key, { response }, SESSION_TTL_SECONDS);
  } catch (error) {
    // The transfer is already decided. Failing to remember the answer must not change it.
    logProblem('could not store the confirm answer', error);
  }
}

/** Give the key back so that a retry of the same session may run again. */
async function releaseKey(dedupe: TransferDependencies['dedupe'], key: string) {
  try {
    await dedupe.release(key);
  } catch (error) {
    logProblem('could not release the confirm key', error);
  }
}

/** The wallet refused the transfer because the sender cannot afford it. */
function isInsufficientFunds(error: unknown): boolean {
  return error instanceof WalletRequestError && error.status === 422 && error.code === 'insufficient_funds';
}

/** Look the two accounts up and move the money. */
async function moveMoney(
  request: { sessionId: string; phoneNumber: string },
  transfer: { recipient: string; kobo: number },
  wallet: TransferDependencies['wallet'],
): Promise<string> {
  const sender = await wallet.getAccountByOwner(normalizePhone(request.phoneNumber));

  if (sender === null) {
    return 'END No account found for this number';
  }

  const recipient = await wallet.getAccountByOwner(transfer.recipient);

  if (recipient === null) {
    return 'END Recipient not found';
  }

  if (recipient.id === sender.id) {
    return 'END You cannot send money to yourself';
  }

  await wallet.transfer({
    from: sender.id,
    to: recipient.id,
    amount: transfer.kobo,
    reference: `ussd-${request.sessionId}-transfer`,
  });

  return 'END Transfer successful';
}

/**
 * The customer confirmed with "1": move the money.
 *
 * Only the first confirmation for a session gets this far. The key is claimed before anything
 * else, so a repeated callback never reaches the wallet. The answer to the first callback is
 * stored, and a repeat is given that same answer. The reference is built from the session id
 * and doubles as the wallet's idempotency key.
 *
 * When the wallet cannot be reached, or does not answer in time, the key is released and nothing
 * is stored, so a retry of the same session can run again. It uses the same reference, so the
 * wallet can never move the money twice.
 */
export async function confirmTransfer(
  request: { sessionId: string; phoneNumber: string },
  transfer: { recipient: string; kobo: number },
  deps: TransferDependencies,
): Promise<string> {
  const key = `${request.sessionId}:confirm`;

  const claimed = await deps.dedupe.acquire(key, SESSION_TTL_SECONDS);

  if (!claimed) {
    // A repeat. If there is no stored answer yet, the first callback is still being processed
    // (or ended without one), and the outcome is not known.
    const stored = await deps.sessions.get(key);

    return typeof stored?.response === 'string' ? stored.response : 'END Request already received';
  }

  try {
    const response = await moveMoney(request, transfer, deps.wallet);

    await rememberAnswer(deps.sessions, key, response);

    return response;
  } catch (error) {
    if (isInsufficientFunds(error)) {
      // A final answer for this session, so it is remembered like any other.
      await rememberAnswer(deps.sessions, key, INSUFFICIENT_FUNDS);

      return INSUFFICIENT_FUNDS;
    }

    if (error instanceof WalletNetworkError) {
      logProblem('wallet not reachable', error);
      await releaseKey(deps.dedupe, key);

      return error instanceof WalletTimeoutError ? STATUS_UNKNOWN : UNAVAILABLE;
    }

    // Anything else is left to the generic answer given by the route.
    throw error;
  }
}