import { afterEach, describe, expect, it } from 'vitest';
import {
  WalletClient,
  WalletNetworkError,
  WalletRequestError,
  WalletServerError,
  WalletTimeoutError,
} from '../src/clients/walletClient';
import { sendJson, startMockServer, stopAllMockServers, stopMockServer } from './helpers/mockServer';

const TOKEN = 'test-service-token';

const FROM = '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e90';
const TO = '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e91';

const input = { from: FROM, to: TO, amount: 150000, reference: 'ussd-sess-123-transfer' };

/** What the wallet answers for a transfer. */
const walletTransfer = {
  id: '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e92',
  reference: 'ussd-sess-123-transfer',
  type: 'internal',
  status: 'success',
  from_account_id: FROM,
  to_account_id: TO,
  amount_minor: 150000,
};

function clientFor(baseUrl: string, timeoutMs = 2000): WalletClient {
  return new WalletClient({ baseUrl, serviceToken: TOKEN, timeoutMs });
}

/** Run a call that must fail, and return the error it threw. */
async function failureOf(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (error) {
    return error;
  }

  throw new Error('Expected the call to fail, but it succeeded.');
}

describe('WalletClient.transfer', () => {
  afterEach(stopAllMockServers);

  it('sends the idempotency key (equal to the reference) and the body', async () => {
    const { url, requests } = await startMockServer((res) => sendJson(res, 201, walletTransfer));

    await clientFor(url).transfer(input);

    expect(requests).toHaveLength(1);

    const [request] = requests;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/api/transfers');
    expect(request.headers['idempotency-key']).toBe('ussd-sess-123-transfer');
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers.accept).toBe('application/json');

    const body = JSON.parse(request.body);
    expect(body).toEqual({
      reference: 'ussd-sess-123-transfer',
      from_account_id: FROM,
      to_account_id: TO,
      amount_minor: 150000,
    });
    // Money is a whole number of kobo, never a string or a fraction.
    expect(Number.isInteger(body.amount_minor)).toBe(true);
  });

  it('returns the created transfer', async () => {
    const { url } = await startMockServer((res) => sendJson(res, 201, walletTransfer));

    expect(await clientFor(url).transfer(input)).toEqual({
      id: walletTransfer.id,
      reference: 'ussd-sess-123-transfer',
      type: 'internal',
      status: 'success',
      fromAccountId: FROM,
      toAccountId: TO,
      amountMinor: 150000,
    });
  });

  it('returns the transfer for a replay too (200)', async () => {
    const { url } = await startMockServer((res) => sendJson(res, 200, walletTransfer));

    const result = await clientFor(url).transfer(input);

    expect(result.id).toBe(walletTransfer.id);
    expect(result.status).toBe('success');
  });

  it('sends the same idempotency key every time the same transfer is attempted', async () => {
    const { url, requests } = await startMockServer((res) => sendJson(res, 200, walletTransfer));
    const client = clientFor(url);

    await client.transfer(input);
    await client.transfer(input);

    expect(requests.map((request) => request.headers['idempotency-key'])).toEqual([
      'ussd-sess-123-transfer',
      'ussd-sess-123-transfer',
    ]);
  });

  it.each([
    [422, 'insufficient_funds'],
    [409, 'idempotency_key_in_flight'],
    [422, 'idempotency_key_mismatch'],
    [400, 'idempotency_key_required'],
  ])('throws a WalletRequestError with the wallet code for %s %s', async (status, code) => {
    const { url } = await startMockServer((res) => sendJson(res, status, { message: 'Refused.', code }));

    const error = await failureOf(clientFor(url).transfer(input));

    expect(error).toBeInstanceOf(WalletRequestError);
    expect((error as WalletRequestError).status).toBe(status);
    expect((error as WalletRequestError).code).toBe(code);
  });

  it('keeps the validation errors of a 422', async () => {
    const body = { message: 'The selected from account id is invalid.', errors: { from_account_id: ['invalid'] } };
    const { url } = await startMockServer((res) => sendJson(res, 422, body));

    const error = (await failureOf(clientFor(url).transfer(input))) as WalletRequestError;

    expect(error).toBeInstanceOf(WalletRequestError);
    expect(error.body).toEqual(body);
  });

  it('throws a WalletServerError when the wallet fails', async () => {
    const { url } = await startMockServer((res) => sendJson(res, 500, { message: 'Server Error' }));

    expect(await failureOf(clientFor(url).transfer(input))).toBeInstanceOf(WalletServerError);
  });

  it('throws a WalletTimeoutError when the wallet is too slow, after sending the request', async () => {
    const { url, requests } = await startMockServer((res) => {
      setTimeout(() => sendJson(res, 201, walletTransfer), 500);
    });

    const error = await failureOf(clientFor(url, 50).transfer(input));

    expect(error).toBeInstanceOf(WalletTimeoutError);
    // The request did go out, so the transfer may have been processed. A retry must reuse the key.
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['idempotency-key']).toBe('ussd-sess-123-transfer');
  });

  it('throws a WalletNetworkError when the wallet cannot be reached', async () => {
    const { url, server } = await startMockServer((res) => sendJson(res, 201, walletTransfer));

    await stopMockServer(server);

    const error = await failureOf(clientFor(url).transfer(input));

    expect(error).toBeInstanceOf(WalletNetworkError);
    expect(error).not.toBeInstanceOf(WalletTimeoutError);
  });

  it.each([
    ['an id is missing', { ...walletTransfer, id: undefined }],
    ['the reference is missing', { ...walletTransfer, reference: undefined }],
    ['the status is missing', { ...walletTransfer, status: undefined }],
    ['an account id is missing', { ...walletTransfer, to_account_id: undefined }],
    ['the amount is a string', { ...walletTransfer, amount_minor: '150000' }],
    ['the amount is a fraction', { ...walletTransfer, amount_minor: 1500.5 }],
    ['the body is null', null],
  ])('throws a WalletServerError when %s', async (_name, body) => {
    const { url } = await startMockServer((res) => sendJson(res, 201, body));

    const error = await failureOf(clientFor(url).transfer(input));

    expect(error).toBeInstanceOf(WalletServerError);
    expect((error as WalletServerError).message).toContain('unexpected format');
  });

  describe('input checks (nothing is sent when the input is wrong)', () => {
    it.each([
      ['zero', 0],
      ['negative', -100],
      ['a fraction', 1500.5],
      ['not a number', Number.NaN],
      ['infinite', Number.POSITIVE_INFINITY],
      ['too large to be exact', Number.MAX_SAFE_INTEGER + 1],
      ['a string', '150000' as unknown as number],
    ])('rejects an amount that is %s', async (_name, amount) => {
      const { url, requests } = await startMockServer((res) => sendJson(res, 201, walletTransfer));

      await expect(clientFor(url).transfer({ ...input, amount })).rejects.toThrow(RangeError);

      expect(requests).toHaveLength(0);
    });

    it.each([
      ['empty', ''],
      ['blank', '   '],
      ['containing a space', 'ussd sess 1'],
      ['containing a newline', 'ussd-sess\n1'],
      ['containing a tab', 'ussd-sess\t1'],
      ['not ASCII', 'ussd-séssion-1'],
      ['256 characters long', 'x'.repeat(256)],
    ])('rejects a reference that is %s', async (_name, reference) => {
      const { url, requests } = await startMockServer((res) => sendJson(res, 201, walletTransfer));

      await expect(clientFor(url).transfer({ ...input, reference })).rejects.toThrow(RangeError);

      expect(requests).toHaveLength(0);
    });

    it('accepts a reference of exactly 255 characters', async () => {
      const reference = 'x'.repeat(255);
      const { url, requests } = await startMockServer((res) =>
        sendJson(res, 201, { ...walletTransfer, reference }),
      );

      await clientFor(url).transfer({ ...input, reference });

      expect(requests).toHaveLength(1);
      expect(requests[0].headers['idempotency-key']).toBe(reference);
    });
  });
});