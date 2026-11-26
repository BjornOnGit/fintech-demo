/**
 * Put a phone number into the local Nigerian format that wallet accounts use (`0803...`).
 *
 * Telcos send international numbers (`+2348031234567`), while accounts and the numbers typed
 * into the menu use the 11-digit local format. Spaces and hyphens are removed. Anything that is
 * not a Nigerian number is only tidied, not converted.
 */
export function normalizePhone(phone: string): string {
  const tidy = phone.replace(/[\s-]/g, '');
  const international = /^\+?234(\d{10})$/.exec(tidy);

  return international ? `0${international[1]}` : tidy;
}