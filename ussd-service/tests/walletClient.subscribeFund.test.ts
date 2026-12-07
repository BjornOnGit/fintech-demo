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

const ACCOUNT = '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e90';

const input = {
  accountId: ACCOUNT,
  fundCode: 'DEMO-MMF',
  amountMinor: 100000,
  reference: 'ussd-sess-123-fund',
};

/** What the wallet answers for a subscription order. */
const walletOrder = {
  id: '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e93',
  reference: 'ussd-sess-123-fund',
  fund_code: 'DEMO-MMF',
  account_id: ACCOUNT,
  type: 'subscription',
  status: 'pending',
  amount_minor: 100000,
  units: null,
  order_date: '2026-12-01',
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

describe('WalletClient.subscribeFund', () => {
  afterEach(stopAllMockServers);

  it('sends the idempotency key (equal to the reference) and the body', async () => {
    const { url, requests } = await startMockServer((res) => sendJson(res, 201, walletOrder));

    await clientFor(url).subscribeFund(input);

    expect(requests).toHaveLength(1);

    const [request] = requests;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/api/funds/DEMO-MMF/orders');
    expect(request.headers['idempotency-key']).toBe('ussd-sess-123-fund');
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers.accept).toBe('application/json');

    const body = JSON.parse(request.body);
    expect(body).toEqual({
      type: 'subscription',
      account_id: ACCOUNT,
      amount_minor: 100000,
    });
    // The reference travels in the header only, and money is a whole number of kobo.
    expect(body).not.toHaveProperty('reference');
    expect(Number.isInteger(body.amount_minor)).toBe(true);
  });

  it('puts the fund code in the path, URL-encoded', async () => {
    const { url, requests } = await startMockServer((res) => sendJson(res, 201, walletOrder));

    await clientFor(url).subscribeFund({ ...input, fundCode: 'A/B?c' });

    expect(requests[0].url).toBe('/api/funds/A%2FB%3Fc/orders');
  });

  it('returns the created order', async () => {
    const { url } = await startMockServer((res) => sendJson(res, 201, walletOrder));

    expect(await clientFor(url).subscribeFund(input)).toEqual({
      id: walletOrder.id,
      reference: 'ussd-sess-123-fund',
      fundCode: 'DEMO-MMF',
      accountId: ACCOUNT,
      type: 'subscription',
      status: 'pending',
      amountMinor: 100000,
      units: null,
      orderDate: '2026-12-01',
    });
  });

  it('returns the order for a replay too (200)', async () => {
    const { url } = await startMockServer((res) => sendJson(res, 200, walletOrder));

    const result = await clientFor(url).subscribeFund(input);

    expect(result.id).toBe(walletOrder.id);
    expect(result.status).toBe('pending');
  });

  it('sends the same idempotency key every time the same order is attempted', async () => {
    const { url, requests } = await startMockServer((res) => sendJson(res, 200, walletOrder));
    const client = clientFor(url);

    await client.subscribeFund(input);
    await client.subscribeFund(input);

    expect(requests.map((request) => request.headers['idempotency-key'])).toEqual([
      'ussd-sess-123-fund',
      'ussd-sess-123-fund',
    ]);
  });

  it.each([
    [422, 'insufficient_funds'],
    [422, 'fund_inactive'],
    [404, 'fund_not_found'],
    [409, 'idempotency_key_in_flight'],
    [422, 'idempotency_key_mismatch'],
    [400, 'idempotency_key_required'],
  ])('throws a WalletRequestError with the wallet code for %s %s', async (status, code) => {
    const { url } = await startMockServer((res) => sendJson(res, status, { message: 'Refused.', code }));

    const error = await failureOf(clientFor(url).subscribeFund(input));

    expect(error).toBeInstanceOf(WalletRequestError);
    expect((error as WalletRequestError).status).toBe(status);
    expect((error as WalletRequestError).code).toBe(code);
  });

  it('keeps the validation errors of a 422', async () => {
    const body = { message: 'The selected account id is invalid.', errors: { account_id: ['invalid'] } };
    const { url } = await startMockServer((res) => sendJson(res, 422, body));

    const error = (await failureOf(clientFor(url).subscribeFund(input))) as WalletRequestError;

    expect(error).toBeInstanceOf(WalletRequestError);
    expect(error.body).toEqual(body);
  });

  it('throws a WalletServerError when the wallet fails', async () => {
    const { url } = await startMockServer((res) => sendJson(res, 500, { message: 'Server Error' }));

    expect(await failureOf(clientFor(url).subscribeFund(input))).toBeInstanceOf(WalletServerError);
  });

  it('throws a WalletTimeoutError when the wallet is too slow, after sending the request', async () => {
    const { url, requests } = await startMockServer((res) => {
      setTimeout(() => sendJson(res, 201, walletOrder), 500);
    });

    const error = await failureOf(clientFor(url, 50).subscribeFund(input));

    expect(error).toBeInstanceOf(WalletTimeoutError);
    // The request did go out, so the order may have been created. A retry must reuse the key.
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['idempotency-key']).toBe('ussd-sess-123-fund');
  });

  it('throws a WalletNetworkError when the wallet cannot be reached', async () => {
    const { url, server } = await startMockServer((res) => sendJson(res, 201, walletOrder));

    await stopMockServer(server);

    const error = await failureOf(clientFor(url).subscribeFund(input));

    expect(error).toBeInstanceOf(WalletNetworkError);
    expect(error).not.toBeInstanceOf(WalletTimeoutError);
  });

  it.each([
    ['an id is missing', { ...walletOrder, id: undefined }],
    ['the reference is missing', { ...walletOrder, reference: undefined }],
    ['the fund code is missing', { ...walletOrder, fund_code: undefined }],
    ['the account id is missing', { ...walletOrder, account_id: undefined }],
    ['the type is missing', { ...walletOrder, type: undefined }],
    ['the status is missing', { ...walletOrder, status: undefined }],
    ['the order date is missing', { ...walletOrder, order_date: undefined }],
    ['the amount is missing', { ...walletOrder, amount_minor: undefined }],
    ['the amount is a string', { ...walletOrder, amount_minor: '100000' }],
    ['the amount is a fraction', { ...walletOrder, amount_minor: 1000.5 }],
    ['the units are missing', { ...walletOrder, units: undefined }],
    ['the units are a number', { ...walletOrder, units: 8000 }],
    ['the body is null', null],
  ])('throws a WalletServerError when %s', async (_name, body) => {
    const { url } = await startMockServer((res) => sendJson(res, 201, body));

    const error = await failureOf(clientFor(url).subscribeFund(input));

    expect(error).toBeInstanceOf(WalletServerError);
    expect((error as WalletServerError).message).toContain('unexpected format');
  });

  it('accepts units once the order has been priced', async () => {
    const priced = { ...walletOrder, status: 'settled', units: '8000.000000' };
    const { url } = await startMockServer((res) => sendJson(res, 200, priced));

    const result = await clientFor(url).subscribeFund(input);

    expect(result.units).toBe('8000.000000');
    expect(result.status).toBe('settled');
  });

  describe('input checks (nothing is sent when the input is wrong)', () => {
    it.each([
      ['zero', 0],
      ['negative', -100],
      ['a fraction', 1500.5],
      ['not a number', Number.NaN],
      ['infinite', Number.POSITIVE_INFINITY],
      ['too large to be exact', Number.MAX_SAFE_INTEGER + 1],
      ['a string', '100000' as unknown as number],
    ])('rejects an amount that is %s', async (_name, amountMinor) => {
      const { url, requests } = await startMockServer((res) => sendJson(res, 201, walletOrder));

      await expect(clientFor(url).subscribeFund({ ...input, amountMinor })).rejects.toThrow(RangeError);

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
      const { url, requests } = await startMockServer((res) => sendJson(res, 201, walletOrder));

      await expect(clientFor(url).subscribeFund({ ...input, reference })).rejects.toThrow(RangeError);

      expect(requests).toHaveLength(0);
    });

    it.each([
      ['empty', ''],
      ['blank', '   '],
      ['containing a space', 'DEMO MMF'],
      ['containing a newline', 'DEMO\nMMF'],
      ['not ASCII', 'DÉMO-MMF'],
      ['256 characters long', 'x'.repeat(256)],
    ])('rejects a fund code that is %s', async (_name, fundCode) => {
      const { url, requests } = await startMockServer((res) => sendJson(res, 201, walletOrder));

      await expect(clientFor(url).subscribeFund({ ...input, fundCode })).rejects.toThrow(RangeError);

      expect(requests).toHaveLength(0);
    });

    it('accepts a reference of exactly 255 characters', async () => {
      const reference = 'x'.repeat(255);
      const { url, requests } = await startMockServer((res) =>
        sendJson(res, 201, { ...walletOrder, reference }),
      );

      await clientFor(url).subscribeFund({ ...input, reference });

      expect(requests).toHaveLength(1);
      expect(requests[0].headers['idempotency-key']).toBe(reference);
    });
  });
});