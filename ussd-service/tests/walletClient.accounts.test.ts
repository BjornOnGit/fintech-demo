import { afterEach, describe, expect, it } from 'vitest';
import {
  WalletClient,
  WalletNetworkError,
  WalletRequestError,
  WalletServerError,
} from '../src/clients/walletClient';
import { sendJson, startMockServer, stopAllMockServers, stopMockServer } from './helpers/mockServer';

const TOKEN = 'test-service-token';

const account = {
  id: '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e90',
  owner_ref: '08031234567',
  currency: 'NGN',
  balance_minor: 250000,
};

function clientFor(baseUrl: string): WalletClient {
  return new WalletClient({ baseUrl, serviceToken: TOKEN, timeoutMs: 2000 });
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

describe('WalletClient.getAccountByOwner', () => {
  afterEach(stopAllMockServers);

  it('returns the account when the wallet finds one', async () => {
    const { url, requests } = await startMockServer((res) => sendJson(res, 200, account));

    const result = await clientFor(url).getAccountByOwner('08031234567');

    expect(result).toEqual({
      id: account.id,
      ownerRef: '08031234567',
      currency: 'NGN',
      balanceMinor: 250000,
    });

    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('GET');
    expect(requests[0].url).toBe('/api/accounts/by-owner/08031234567');
    expect(requests[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('returns null when the wallet has no such account', async () => {
    const { url } = await startMockServer((res) =>
      sendJson(res, 404, { message: 'No query results for model [App\\Models\\Account].' }),
    );

    expect(await clientFor(url).getAccountByOwner('08099999999')).toBeNull();
  });

  it('does not treat a 404 that is not from the wallet as "no such account"', async () => {
    const { url } = await startMockServer((res) => {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('<html>404 Not Found</html>');
    });

    const error = await failureOf(clientFor(url).getAccountByOwner('08031234567'));

    expect(error).toBeInstanceOf(WalletRequestError);
    expect((error as WalletRequestError).status).toBe(404);
  });

  it('encodes the phone number in the path', async () => {
    const { url, requests } = await startMockServer((res) => sendJson(res, 404, { message: 'Not found.' }));

    await clientFor(url).getAccountByOwner('+2348031234567');

    expect(requests[0].url).toBe('/api/accounts/by-owner/%2B2348031234567');
  });

  it('does not mistake a wrong service token for a missing account', async () => {
    const { url } = await startMockServer((res) =>
      sendJson(res, 401, { message: 'Unauthenticated.', code: 'unauthenticated' }),
    );

    const error = await failureOf(clientFor(url).getAccountByOwner('08031234567'));

    expect(error).toBeInstanceOf(WalletRequestError);
    expect((error as WalletRequestError).status).toBe(401);
    expect((error as WalletRequestError).code).toBe('unauthenticated');
  });

  it('throws a WalletServerError when the wallet fails', async () => {
    const { url } = await startMockServer((res) => sendJson(res, 500, { message: 'Server Error' }));

    expect(await failureOf(clientFor(url).getAccountByOwner('08031234567'))).toBeInstanceOf(
      WalletServerError,
    );
  });

  it('throws a WalletNetworkError when the wallet cannot be reached', async () => {
    const { url, server } = await startMockServer((res) => sendJson(res, 200, account));

    await stopMockServer(server);

    expect(await failureOf(clientFor(url).getAccountByOwner('08031234567'))).toBeInstanceOf(
      WalletNetworkError,
    );
  });

  it.each([
    ['an id is missing', { ...account, id: undefined }],
    ['the owner_ref is not a string', { ...account, owner_ref: 8031234567 }],
    ['the currency is missing', { ...account, currency: undefined }],
    ['the balance is missing', { ...account, balance_minor: undefined }],
    ['the balance is a string', { ...account, balance_minor: '250000' }],
    ['the balance is a fraction', { ...account, balance_minor: 2500.5 }],
    ['the body is null', null],
    ['the body is a list', [account]],
  ])('throws a WalletServerError when %s', async (_name, body) => {
    const { url } = await startMockServer((res) => sendJson(res, 200, body));

    const error = await failureOf(clientFor(url).getAccountByOwner('08031234567'));

    expect(error).toBeInstanceOf(WalletServerError);
    expect((error as WalletServerError).message).toContain('unexpected format');
  });
});