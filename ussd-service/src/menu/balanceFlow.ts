import type { WalletClient } from '../clients/walletClient';
import { formatNaira } from '../money';
import { normalizePhone } from '../phone';

/** The part of the wallet client that the balance flow needs. */
export type BalanceWallet = Pick<WalletClient, 'getAccountByOwner'>;

/**
 * "1. Balance": look the customer's account up by their phone number and show the balance.
 * A wallet failure is not handled here. It is thrown, and the route turns it into a message.
 */
export async function balanceFlow(phoneNumber: string, wallet: BalanceWallet): Promise<string> {
  const account = await wallet.getAccountByOwner(normalizePhone(phoneNumber));

  if (account === null) {
    return 'END No account found for this number';
  }

  return `END Your balance is ${formatNaira(account.balanceMinor)}`;
}