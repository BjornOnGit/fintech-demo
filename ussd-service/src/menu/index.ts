import { balanceFlow, type BalanceWallet } from './balanceFlow';
import { confirmTransfer, type TransferDependencies } from './confirmTransfer';
import { mainMenu } from './mainMenu';
import { confirmedTransfer, transferFlow } from './transferFlow';

export type { TransferDependencies } from './confirmTransfer';

/** Everything the menu flows need from the outside world. */
export interface MenuDependencies {
  wallet: BalanceWallet;
  transfers: TransferDependencies;
}

/**
 * Decide the answer to one USSD request from the text entered so far.
 * An empty text is the main menu. Otherwise the first choice picks the flow.
 */
export async function handleMenu(
  request: { sessionId: string; text: string; phoneNumber: string },
  deps: MenuDependencies,
): Promise<string> {
  const menu = mainMenu(request.text);

  if (menu !== null) {
    return menu;
  }

  if (request.text === '1') {
    return balanceFlow(request.phoneNumber, deps.wallet);
  }

  const transfer = transferFlow(request.text);

  if (transfer !== null) {
    return transfer;
  }

  const confirmed = confirmedTransfer(request.text);

  if (confirmed !== null) {
    return confirmTransfer(request, confirmed, deps.transfers);
  }

  // The buy-units flow arrives in a later task.
  return 'END Service not available yet.';
}