/**
 * Format an amount in kobo as naira for display, for example 250000 -> "N2,500.00".
 * This is for showing money to a customer only. All arithmetic stays in whole kobo.
 */
export function formatNaira(kobo: number): string {
  if (!Number.isSafeInteger(kobo) || kobo < 0) {
    throw new RangeError('A naira amount must be built from a non-negative whole number of kobo.');
  }

  // BigInt keeps the split into naira and kobo exact, with no floating-point division.
  const amount = BigInt(kobo);
  const naira = (amount / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = (amount % 100n).toString().padStart(2, '0');

  return `N${naira}.${rest}`;
}