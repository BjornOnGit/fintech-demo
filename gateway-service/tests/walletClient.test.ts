import { afterEach, describe, expect, it } from 'vitest';
import {
  WalletClient,
  WalletError,
  WalletNetworkError,
  WalletRequestError,
  WalletResponseError,
  WalletServerError,
  WalletTimeoutError,
} from '../src/clients/walletClient';
import { startMockServer, type MockReply, type MockServer } from './helpers/mockServer';

const TOKEN = 'secret-service-token';
const ACCOUNT_ID = '01a1fe65-dbb5-7ee1-8901-090d393916df';
const credit = { reference: 'fund-1', accountId: ACCOUNT_ID, amountMinor: 100000 };

describe('WalletClient.creditFunding', () => {
  let server: MockServer;

  const clientFor = async (reply: (request: { method: string }) => MockReply, timeoutMs?: number) => {
    server = await startMockServer(reply);

    return new WalletClient({ baseUrl: server.url, serviceToken: TOKEN, timeoutMs });
  };

  afterEach(async () => {
    await server?.close();
  });

  describe('what it sends', () => {
    it('posts the credit to the funding endpoint with the bearer token', async () => {
      const client = await clientFor(() => ({ status: 201, json: { reference: 'fund-1' } }));

      await client.creditFunding(credit);

      expect(server.requests).toHaveLength(1);

      const [request] = server.requests;
      expect(request.method).toBe('POST');
      expect(request.path).toBe('/api/internal/funding/credit');
      expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(request.headers['content-type']).toBe('application/json');
      expect(request.headers.accept).toBe('application/json');
      expect(JSON.parse(request.body)).toEqual({
        reference: 'fund-1',
        account_id: ACCOUNT_ID,
        amount_minor: 100000,
      });
    });

    it('copes with a trailing slash on the base URL', async () => {
      server = await startMockServer(() => ({ status: 201, json: {} }));
      const client = new WalletClient({ baseUrl: `${server.url}///`, serviceToken: TOKEN });

      await client.creditFunding(credit);

      expect(server.requests[0].path).toBe('/api/internal/funding/credit');
    });
  });

  describe('success', () => {
    it('reports a new credit when the wallet answers 201', async () => {
      const client = await clientFor(() => ({ status: 201, json: { reference: 'fund-1' } }));

      expect(await client.creditFunding(credit)).toEqual({ created: true });
    });

    it('reports an earlier credit when the wallet answers 200', async () => {
      const client = await clientFor(() => ({ status: 200, json: { reference: 'fund-1' } }));

      expect(await client.creditFunding(credit)).toEqual({ created: false });
    });
  });

  describe('the wallet refusing the request', () => {
    it.each([
      [401, { message: 'Unauthenticated.', code: 'unauthenticated' }, 'unauthenticated'],
      [409, { message: 'Reference already used.', code: 'reference_conflict' }, 'reference_conflict'],
      [422, { message: 'The amount minor field is required.', errors: {} }, undefined],
    ])('throws a WalletRequestError for %i', async (status, json, code) => {
      const client = await clientFor(() => ({ status, json }));

      const error = await client.creditFunding(credit).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(WalletRequestError);
      expect(error).toBeInstanceOf(WalletError);
      expect(error).toMatchObject({ status, code, message: json.message });
    });

    it('still throws a WalletRequestError when a 4xx answer is not JSON', async () => {
      const client = await clientFor(() => ({ status: 404, text: '<html>Not Found</html>' }));

      const error = await client.creditFunding(credit).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(WalletRequestError);
      expect(error).toMatchObject({ status: 404, code: undefined });
    });
  });

  describe('the wallet failing', () => {
    it.each([500, 502, 503])('throws a WalletServerError for %i', async (status) => {
      const client = await clientFor(() => ({ status, json: { message: 'Server Error' } }));

      const error = await client.creditFunding(credit).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(WalletServerError);
      expect(error).toBeInstanceOf(WalletError);
      expect(error).toMatchObject({ status });
    });

    it('throws a WalletNetworkError when the connection is cut', async () => {
      const client = await clientFor(() => ({ dropConnection: true }));

      await expect(client.creditFunding(credit)).rejects.toBeInstanceOf(WalletNetworkError);
    });

    it('throws a WalletNetworkError when nothing is listening', async () => {
      server = await startMockServer(() => ({ status: 201, json: {} }));
      const client = new WalletClient({ baseUrl: server.url, serviceToken: TOKEN });
      await server.close();

      await expect(client.creditFunding(credit)).rejects.toBeInstanceOf(WalletNetworkError);
    });

    it('throws a WalletTimeoutError when the wallet is too slow', async () => {
      const client = await clientFor(() => ({ status: 201, json: {}, delayMs: 500 }), 50);

      await expect(client.creditFunding(credit)).rejects.toBeInstanceOf(WalletTimeoutError);
    });

    it('waits 5 seconds by default', async () => {
      server = await startMockServer(() => ({ status: 201, json: {} }));
      const client = new WalletClient({ baseUrl: server.url, serviceToken: TOKEN });

      expect(client.timeoutMs).toBe(5000);
    });
  });

  describe('an answer it cannot trust', () => {
    it('throws a WalletResponseError, and does not follow a redirect', async () => {
      const client = await clientFor(() => ({ status: 302, headers: { Location: '/somewhere-else' } }));

      await expect(client.creditFunding(credit)).rejects.toBeInstanceOf(WalletResponseError);
      expect(server.requests).toHaveLength(1);
    });

    it.each([
      ['a success that is not JSON', { status: 201, text: 'ok' }],
      ['a success that is a JSON array', { status: 200, json: [] }],
      ['an empty success', { status: 204 }],
    ])('throws a WalletResponseError for %s', async (_name, reply) => {
      const client = await clientFor(() => reply);

      const error = await client.creditFunding(credit).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(WalletResponseError);
      expect(error).toBeInstanceOf(WalletError);
    });
  });

  describe('bad input', () => {
    it.each([
      ['an empty reference', { ...credit, reference: '' }],
      ['a reference with a space', { ...credit, reference: 'fund 1' }],
      ['a reference that is too long', { ...credit, reference: 'r'.repeat(256) }],
      ['a reference with non-ASCII text', { ...credit, reference: 'fünd-1' }],
      ['an account id that is not a UUID', { ...credit, accountId: '12345' }],
      ['an empty account id', { ...credit, accountId: '' }],
      ['an amount of zero', { ...credit, amountMinor: 0 }],
      ['a negative amount', { ...credit, amountMinor: -1 }],
      ['a fractional amount', { ...credit, amountMinor: 10.5 }],
      ['an amount too large to hold exactly', { ...credit, amountMinor: 2 ** 53 }],
      ['an amount that is not a number', { ...credit, amountMinor: Number.NaN }],
    ])('throws a TypeError for %s and sends nothing', async (_name, input) => {
      const client = await clientFor(() => ({ status: 201, json: {} }));

      await expect(client.creditFunding(input)).rejects.toBeInstanceOf(TypeError);
      expect(server.requests).toHaveLength(0);
    });
  });

  it('never puts the service token in an error', async () => {
    const client = await clientFor(() => ({ status: 500, json: { message: 'boom' } }));

    const error = (await client.creditFunding(credit).catch((caught: unknown) => caught)) as Error;

    expect(error.message).not.toContain(TOKEN);
    expect(String(error.stack)).not.toContain(TOKEN);
  });
});