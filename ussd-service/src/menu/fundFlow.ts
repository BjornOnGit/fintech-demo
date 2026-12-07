import { formatNaira } from '../money';

const ASK_AMOUNT = 'CON Enter amount to invest';
const INVALID_AMOUNT = 'CON Invalid amount. Enter amount to invest';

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

/** Where a purchase has got to, read from the text. */
type Progress =
  | { step: 'amount'; invalid: boolean }
  | { step: 'confirm'; kobo: number; answer: '1' | '2' | null };

/**
 * Read a purchase from the text entered so far, or return null if the text is not a purchase.
 *
 * The telco keeps every entry in `text`, even ones we rejected, so a retry shows up as an extra
 * entry. Each step therefore reads the entries in order and takes the first valid one.
 */
function readPurchase(text: string): Progress | null {
  const steps = text.split('*');

  if (steps[0] !== '3') {
    return null;
  }

  const entries = steps.slice(1);
  const amountAt = entries.findIndex((entry) => toKobo(entry) !== null);

  if (amountAt === -1) {
    return { step: 'amount', invalid: entries.length > 0 };
  }

  const kobo = toKobo(entries[amountAt]) as number;

  // The first "1" or "2" is the answer. Anything else the customer typed before it is ignored.
  const answer = entries.slice(amountAt + 1).find((entry) => entry === '1' || entry === '2');

  return { step: 'confirm', kobo, answer: answer === '1' || answer === '2' ? answer : null };
}

/**
 * "3. Buy units": the next prompt, read from the text entered so far.
 *
 * Returns null when the text is not a purchase, and also when the customer has confirmed
 * with "1", which is handled by `confirmedFundPurchase` and `confirmFundPurchase`.
 */
export function fundFlow(text: string): string | null {
  const progress = readPurchase(text);

  if (progress === null) {
    return null;
  }

  if (progress.step === 'amount') {
    return progress.invalid ? INVALID_AMOUNT : ASK_AMOUNT;
  }

  if (progress.answer === '2') {
    return 'END Purchase cancelled';
  }

  if (progress.answer === '1') {
    return null;
  }

  // No answer yet, or one that is neither "1" nor "2": (re)ask the question.
  return `CON Invest ${formatNaira(progress.kobo)} in the money market fund?\n1. Yes\n2. No`;
}

/**
 * The amount (in kobo) of a purchase the customer has confirmed with "1",
 * or null if the text is not a confirmed purchase.
 */
export function confirmedFundPurchase(text: string): { kobo: number } | null {
  const progress = readPurchase(text);

  if (progress === null || progress.step !== 'confirm' || progress.answer !== '1') {
    return null;
  }

  return { kobo: progress.kobo };
}