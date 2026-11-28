import { describe, expect, it } from 'vitest';
import { sign, verify } from '../src/core/signature';

const secret = 'webhook-secret';
const body = '{"event_id":"evt-1","reference":"fund-1","amountMinor":100000}';

describe('sign', () => {
  it('matches the published HMAC-SHA256 test vector (RFC 4231, case 2)', () => {
    expect(sign('what do ya want for nothing?', 'Jefe')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('returns 64 lowercase hex characters, the same every time', () => {
    const signature = sign(body, secret);

    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(sign(body, secret)).toBe(signature);
  });

  it('gives the same signature for a string and a Buffer holding the same bytes', () => {
    const text = '{"note":"café ₦"}';

    expect(sign(Buffer.from(text, 'utf8'), secret)).toBe(sign(text, secret));
  });

  it('changes with the body and with the secret', () => {
    expect(sign(`${body} `, secret)).not.toBe(sign(body, secret));
    expect(sign(body, 'another-secret')).not.toBe(sign(body, secret));
  });

  it('refuses an empty secret', () => {
    expect(() => sign(body, '')).toThrow('secret must not be empty');
  });
});

describe('verify', () => {
  const signature = sign(body, secret);

  it('accepts the signature of the exact body and secret', () => {
    expect(verify(body, signature, secret)).toBe(true);
  });

  it('accepts a Buffer body', () => {
    expect(verify(Buffer.from(body), signature, secret)).toBe(true);
  });

  it('accepts the signature in upper case', () => {
    expect(verify(body, signature.toUpperCase(), secret)).toBe(true);
  });

  it.each([
    ['a changed amount', body.replace('100000', '900000')],
    ['an added space', `${body} `],
    ['an added newline', `${body}\n`],
    ['an empty body', ''],
  ])('rejects a tampered body: %s', (_name, tampered) => {
    expect(verify(tampered, signature, secret)).toBe(false);
  });

  it('rejects the wrong secret', () => {
    expect(verify(body, signature, 'another-secret')).toBe(false);
  });

  it.each([
    ['an empty', ''],
    ['a missing', undefined],
    ['a too short', signature.slice(0, -1)],
    ['a too long', `${signature}0`],
    ['a non-hex', 'z'.repeat(64)],
    ['a prefixed', `sha256=${signature}`],
    ['a last-character-changed', signature.slice(0, -1) + (signature.endsWith('0') ? '1' : '0')],
  ])('rejects %s signature', (_name, bad) => {
    expect(verify(body, bad, secret)).toBe(false);
  });

  it('refuses an empty secret instead of accepting anything', () => {
    expect(() => verify(body, signature, '')).toThrow('secret must not be empty');
  });
});