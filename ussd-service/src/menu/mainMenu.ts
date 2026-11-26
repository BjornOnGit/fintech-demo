const MAIN_MENU = 'CON 1. Balance\n2. Transfer\n3. Buy units';

/**
 * The first step of a USSD session: the main menu.
 *
 * It is shown when `text` is empty, which is what the telco sends on the first request.
 * Once the customer has entered anything, this step is over and null is returned,
 * so the caller can hand the request to the flow they chose.
 */
export function mainMenu(text: string): string | null {
  return text === '' ? MAIN_MENU : null;
}