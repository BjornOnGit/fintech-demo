import { createHmac, timingSafeEqual } from 'node:crypto';

// HMAC-SHA256 of the raw request body, as lowercase hex. It has to be computed over the exact
// bytes received, because even a changed space produces a different signature.
export function sign(rawBody: string | Buffer, secret: string): string {
  if (secret === '') {
    throw new Error('The signing secret must not be empty');
  }

  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

// True only when `signature` is the signature of exactly this body under this secret. The
// comparison takes the same time wherever the two values differ, so the response time reveals
// nothing about how close a guess was. Hex is read case-insensitively. A missing or malformed
// signature is simply false, while an empty secret is a configuration error and throws.
export function verify(rawBody: string | Buffer, signature: string | undefined, secret: string): boolean {
  const expected = Buffer.from(sign(rawBody, secret));

  if (typeof signature !== 'string') {
    return false;
  }

  const provided = Buffer.from(signature.toLowerCase());

  return provided.length === expected.length && timingSafeEqual(provided, expected);
}