import { WalletNetworkError, WalletRequestError, WalletTimeoutError, type WalletClient } from '../clients/walletClient';
import { normalizePhone } from '../phone';
import type { DedupeGuard } from '../session/dedupeGuard';
import { SESSION_TTL_SECONDS, type RedisSession } from '../session/redisSession';

/** The one fund customers can buy through USSD. */
export const DEMO_FUND_CODE = 'DEMO-MMF';

/** What confirming a fund purchase needs from the outside world. */
export interface FundPurchaseDependencies {
  wallet: Pick<WalletClient, 'getAccountByOwner' | 'subscribeFund'>;
  dedupe: Pick<DedupeGuard, 'acquire' | 'release'>;
  sessions: Pick<RedisSession, 'get' | 'set'>;
}

const ORDER_RECEIVED = 'END Order received. Units will be allocated once the NAV is published.';
const INSUFFICIENT_FUNDS = 'END Insufficient funds';
const FUND_UNAVAILABLE = 'END This fund is not available right now';
const UNAVAILABLE = 'END Service unavailable, try again';

/**
 * A timeout is not the same as an unreachable wallet: the request did go out, so the order may
 * have been placed. Telling the customer to simply try again could buy twice, because a fresh
 * session gets a fresh reference.
 */
const STATUS_UNKNOWN = 'END Order status unknown. Check your balance before trying again';

function logProblem(what: string, error: unknown): void {
  // Only the message is logged, so the customer's phone number stays out of the logs.
  console.error(`[ussd] ${what}: ${error instanceof Error ? error.message : 'unknown error'}`);
}

/** Keep the answer that was given, so a repeated callback can be given the same one. */
async function rememberAnswer(sessions: FundPurchaseDependencies['sessions'], key: string, response: string) {
  try {
    await sessions.set(key, { response }, SESSION_TTL_SECONDS);
  } catch (error) {
    // The order is already decided. Failing to remember the answer must not change it.
    logProblem('could not store the fund purchase answer', error);
  }
}

/** Give the key back so that a retry of the same session may run again. */
async function releaseKey(dedupe: FundPurchaseDependencies['dedupe'], key: string) {
  try {
    await dedupe.release(key);
  } catch (error) {
    logProblem('could not release the fund purchase key', error);
  }
}

/** The wallet refused the order (422) with this machine-readable code. */
function isRefusedWith(error: unknown, code: string): boolean {
  return error instanceof WalletRequestError && error.status === 422 && error.code === code;
}

/** Look the caller's account up and place the order. */
async function placeOrder(
  request: { phoneNumber: string },
  purchase: { kobo: number },
  reference: string,
  wallet: FundPurchaseDependencies['wallet'],
): Promise<string> {
  const account = await wallet.getAccountByOwner(normalizePhone(request.phoneNumber));

  if (account === null) {
    return 'END No account found for this number';
  }

  await wallet.subscribeFund({
    accountId: account.id,
    fundCode: DEMO_FUND_CODE,
    amountMinor: purchase.kobo,
    reference,
  });

  return ORDER_RECEIVED;
}

/**
 * The customer confirmed with "1": place the order.
 *
 * Only the first confirmation for a session gets this far. The key is claimed before anything
 * else, so a repeated callback never reaches the wallet. The answer to the first callback is
 * stored, and a repeat is given that same answer. The reference is built from the session id
 * and is used as the dedupe key and as the wallet's idempotency key.
 *
 * When the wallet cannot be reached, or does not answer in time, the key is released and nothing
 * is stored, so a retry of the same session can run again. It uses the same reference, so the
 * wallet can never place the order twice.
 */
export async function confirmFundPurchase(
  request: { sessionId: string; phoneNumber: string },
  purchase: { kobo: number },
  deps: FundPurchaseDependencies,
): Promise<string> {
  const reference = `ussd-${request.sessionId}-fund`;

  const claimed = await deps.dedupe.acquire(reference, SESSION_TTL_SECONDS);

  if (!claimed) {
    // A repeat. If there is no stored answer yet, the first callback is still being processed
    // (or ended without one), and the outcome is not known.
    const stored = await deps.sessions.get(reference);

    return typeof stored?.response === 'string' ? stored.response : 'END Request already received';
  }

  try {
    const response = await placeOrder(request, purchase, reference, deps.wallet);

    await rememberAnswer(deps.sessions, reference, response);

    return response;
  } catch (error) {
    // These two are final answers for this session, so they are remembered like any other.
    if (isRefusedWith(error, 'insufficient_funds')) {
      await rememberAnswer(deps.sessions, reference, INSUFFICIENT_FUNDS);

      return INSUFFICIENT_FUNDS;
    }

    if (isRefusedWith(error, 'fund_inactive')) {
      await rememberAnswer(deps.sessions, reference, FUND_UNAVAILABLE);

      return FUND_UNAVAILABLE;
    }

    if (error instanceof WalletNetworkError) {
      logProblem('wallet not reachable', error);
      await releaseKey(deps.dedupe, reference);

      return error instanceof WalletTimeoutError ? STATUS_UNKNOWN : UNAVAILABLE;
    }

    // Anything else is left to the generic answer given by the route.
    throw error;
  }
}