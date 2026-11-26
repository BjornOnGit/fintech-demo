import { formatNaira } from '../money';

const ASK_RECIPIENT = 'CON Enter recipient number';
const INVALID_RECIPIENT = 'CON Invalid number. Enter recipient number';
const ASK_AMOUNT = 'CON Enter amount';
const INVALID_AMOUNT = 'CON Invalid amount. Enter amount';

/** An 11-digit Nigerian number in the local format: a 0 followed by 10 digits. */
const RECIPIENT_PATTERN = /^0\d{10}$/;

/** A positive whole number of naira: digits only, no sign, no decimals, no leading zero. */
const AMOUNT_PATTERN = /^[1-9]\d*$/;

/** The amount in kobo, or null if the entry is not a valid whole-naira amount. */
function toKobo(entry: string): number | null {
  if (!AMOUNT_PATTERN.test(entry)) {
    return null;
  }

  // Kobo are whole numbers. An entry too large to hold exactly in kobo is not accepted.
  const kobo = Number(entry) * 100;

  return Number.isSafeInteger(kobo) ? kobo : null;
}

/** Where a transfer has got to, read from the text. */
type Progress =
  | { step: 'recipient'; invalid: boolean }
  | { step: 'amount'; recipient: string; invalid: boolean }
  | { step: 'confirm'; recipient: string; kobo: number; entered: boolean; answer: '1' | '2' | null };

/**
 * Read a transfer from the text entered so far, or return null if the text is not a transfer.
 *
 * The telco keeps every entry in `text`, even ones we rejected, so a retry shows up as an extra
 * entry. Each step therefore reads the entries in order and takes the first valid one.
 */
function readTransfer(text: string): Progress | null {
  const steps = text.split('*');

  if (steps[0] !== '2') {
    return null;
  }

  const entries = steps.slice(1);
  const recipientAt = entries.findIndex((entry) => RECIPIENT_PATTERN.test(entry));

  if (recipientAt === -1) {
    return { step: 'recipient', invalid: entries.length > 0 };
  }

  const recipient = entries[recipientAt];
  const afterRecipient = entries.slice(recipientAt + 1);
  const amountAt = afterRecipient.findIndex((entry) => toKobo(entry) !== null);

  if (amountAt === -1) {
    return { step: 'amount', recipient, invalid: afterRecipient.length > 0 };
  }

  const kobo = toKobo(afterRecipient[amountAt]) as number;
  const answers = afterRecipient.slice(amountAt + 1);

  // The first "1" or "2" is the answer. Anything else the customer typed before it is ignored.
  const answer = answers.find((entry) => entry === '1' || entry === '2');

  return {
    step: 'confirm',
    recipient,
    kobo,
    entered: answers.length > 0,
    answer: answer === '1' || answer === '2' ? answer : null,
  };
}

/**
 * "2. Transfer": the next prompt, read from the text entered so far.
 *
 * Returns null when the text is not part of a transfer, and also when the customer has
 * confirmed with "1", which is handled by `confirmedTransfer` and `confirmTransfer`.
 */
export function transferFlow(text: string): string | null {
  const progress = readTransfer(text);

  if (progress === null) {
    return null;
  }

  if (progress.step === 'recipient') {
    return progress.invalid ? INVALID_RECIPIENT : ASK_RECIPIENT;
  }

  if (progress.step === 'amount') {
    return progress.invalid ? INVALID_AMOUNT : ASK_AMOUNT;
  }

  if (!progress.entered) {
    return `CON Send ${formatNaira(progress.kobo)} to ${progress.recipient}?\n1. Yes\n2. No`;
  }

  if (progress.answer === '2') {
    return 'END Transfer cancelled';
  }

  return null;
}

/**
 * The recipient and amount (in kobo) of a transfer the customer has confirmed with "1",
 * or null if the text is not a confirmed transfer.
 */
export function confirmedTransfer(text: string): { recipient: string; kobo: number } | null {
  const progress = readTransfer(text);

  if (progress === null || progress.step !== 'confirm' || progress.answer !== '1') {
    return null;
  }

  return { recipient: progress.recipient, kobo: progress.kobo };
}