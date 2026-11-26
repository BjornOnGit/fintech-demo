import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WalletClient,
  WalletError,
  WalletNetworkError,
  WalletRequestError,
  WalletServerError,
  WalletTimeoutError,
} from '../src/clients/walletClient';

const TOKEN = 'test-service-token';

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const servers: Server[] = [];

/** Start a real HTTP server on a free port and record every request it receives. */
async function startServer(respond: (res: ServerResponse, request: RecordedRequest) => void) {
  const requests: RecordedRequest[] = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];

    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const recorded: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      };

      requests.push(recorded);
      respond(res, recorded);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  servers.push(server);

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    server,
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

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

describe('WalletClient', () => {
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  describe('success', () => {
    it('returns the parsed JSON body', async () => {
      const { url } = await startServer((res) => sendJson(res, 200, { id: 'abc', balance_minor: 5000 }));

      const result = await clientFor(url).request('GET', '/api/accounts/abc');

      expect(result).toEqual({ id: 'abc', balance_minor: 5000 });
    });

    it('sends the bearer token, asks for JSON, and calls the right method and path', async () => {
      const { url, requests } = await startServer((res) => sendJson(res, 200, {}));

      await clientFor(url).request('GET', '/api/accounts/by-owner/08031234567');

      expect(requests).toHaveLength(1);
      expect(requests[0].method).toBe('GET');
      expect(requests[0].url).toBe('/api/accounts/by-owner/08031234567');
      expect(requests[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(requests[0].headers.accept).toBe('application/json');
    });

    it('sends a JSON body with a content type', async () => {
      const { url, requests } = await startServer((res) => sendJson(res, 201, { ok: true }));

      await clientFor(url).request('POST', '/api/transfers', {
        body: { reference: 'ref-1', amount_minor: 1500 },
      });

      expect(requests[0].method).toBe('POST');
      expect(requests[0].headers['content-type']).toBe('application/json');
      expect(JSON.parse(requests[0].body)).toEqual({ reference: 'ref-1', amount_minor: 1500 });
    });

    it('sends extra headers, but they cannot replace the token', async () => {
      const { url, requests } = await startServer((res) => sendJson(res, 200, {}));

      await clientFor(url).request('GET', '/x', {
        headers: { 'Idempotency-Key': 'ref-1', Authorization: 'Bearer something-else' },
      });

      expect(requests[0].headers['idempotency-key']).toBe('ref-1');
      expect(requests[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    });

    it('returns undefined for an empty response', async () => {
      const { url } = await startServer((res) => {
        res.writeHead(204);
        res.end();
      });

      expect(await clientFor(url).request('GET', '/x')).toBeUndefined();
    });
  });

  describe('4xx responses', () => {
    it('throws a WalletRequestError for a 422 and keeps the details', async () => {
      const body = {
        message: 'The amount must be a positive integer in kobo.',
        errors: { amount_minor: ['The amount must be a positive integer in kobo.'] },
      };
      const { url } = await startServer((res) => sendJson(res, 422, body));

      const error = await failureOf(clientFor(url).request('POST', '/api/transfers', { body: {} }));

      expect(error).toBeInstanceOf(WalletRequestError);
      expect(error).toBeInstanceOf(WalletError);
      expect(error).not.toBeInstanceOf(WalletNetworkError);

      const requestError = error as WalletRequestError;
      expect(requestError.status).toBe(422);
      expect(requestError.message).toBe('The amount must be a positive integer in kobo.');
      expect(requestError.body).toEqual(body);
    });

    it('exposes the wallet error code when there is one', async () => {
      const { url } = await startServer((res) =>
        sendJson(res, 422, { message: 'Insufficient funds.', code: 'insufficient_funds' }),
      );

      const error = (await failureOf(clientFor(url).request('POST', '/x'))) as WalletRequestError;

      expect(error.code).toBe('insufficient_funds');
    });

    it.each([400, 401, 404, 409, 422])('throws a WalletRequestError for status %s', async (status) => {
      const { url } = await startServer((res) => sendJson(res, status, { message: 'Nope.' }));

      const error = await failureOf(clientFor(url).request('GET', '/x'));

      expect(error).toBeInstanceOf(WalletRequestError);
      expect((error as WalletRequestError).status).toBe(status);
    });

    it('copes with a 4xx that is not JSON', async () => {
      const { url } = await startServer((res) => {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      });

      const error = (await failureOf(clientFor(url).request('GET', '/x'))) as WalletRequestError;

      expect(error).toBeInstanceOf(WalletRequestError);
      expect(error.status).toBe(404);
      expect(error.code).toBeUndefined();
      expect(error.message).toBe('The wallet answered with status 404.');
      expect(error.body).toBe('not found');
    });
  });

  describe('responses that are not a success and not the caller\'s fault', () => {
    it.each([500, 502, 503])('throws a WalletServerError for status %s', async (status) => {
      const { url } = await startServer((res) => sendJson(res, status, { message: 'Server Error' }));

      const error = await failureOf(clientFor(url).request('GET', '/x'));

      expect(error).toBeInstanceOf(WalletServerError);
      expect(error).not.toBeInstanceOf(WalletRequestError);
      expect((error as WalletServerError).status).toBe(status);
    });

    it('throws a WalletServerError when a success response is not JSON', async () => {
      const { url } = await startServer((res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>gateway page</html>');
      });

      const error = await failureOf(clientFor(url).request('GET', '/x'));

      expect(error).toBeInstanceOf(WalletServerError);
      expect((error as WalletServerError).message).toContain('not valid JSON');
    });

    it('does not follow redirects', async () => {
      const { url, requests } = await startServer((res) => {
        res.writeHead(302, { Location: '/login' });
        res.end();
      });

      const error = await failureOf(clientFor(url).request('POST', '/api/transfers', { body: { a: 1 } }));

      expect(error).toBeInstanceOf(WalletServerError);
      expect((error as WalletServerError).status).toBe(302);
      expect(requests).toHaveLength(1);
    });
  });

  describe('network failures', () => {
    it('throws a WalletNetworkError when the connection is refused', async () => {
      const { url, server } = await startServer((res) => sendJson(res, 200, {}));

      // Close the server so nothing is listening on that port any more.
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));

      const error = await failureOf(clientFor(url).request('GET', '/x'));

      expect(error).toBeInstanceOf(WalletNetworkError);
      expect(error).toBeInstanceOf(WalletError);
      expect(error).not.toBeInstanceOf(WalletTimeoutError);
      expect(error).not.toBeInstanceOf(WalletRequestError);
      expect((error as WalletNetworkError).message).toContain('Could not reach the wallet');
      expect((error as WalletNetworkError).cause).toBeDefined();
    });

    it('throws a WalletTimeoutError when the wallet is too slow', async () => {
      const { url } = await startServer((res) => {
        setTimeout(() => sendJson(res, 200, {}), 500);
      });

      const started = Date.now();
      const error = await failureOf(clientFor(url, 50).request('GET', '/x'));

      expect(error).toBeInstanceOf(WalletTimeoutError);
      // A timeout is also a network error, but a different one from "connection refused".
      expect(error).toBeInstanceOf(WalletNetworkError);
      expect(Date.now() - started).toBeLessThan(400);
    });
  });

  it('never puts the service token in an error', async () => {
    const { url, server } = await startServer((res) =>
      sendJson(res, 422, { message: 'The amount must be a positive integer in kobo.' }),
    );

    const requestError = await failureOf(clientFor(url).request('GET', '/x'));

    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));

    const networkError = await failureOf(clientFor(url).request('GET', '/x'));

    for (const error of [requestError, networkError]) {
      expect((error as Error).message).not.toContain(TOKEN);
      expect(JSON.stringify(error)).not.toContain(TOKEN);
    }
  });
});