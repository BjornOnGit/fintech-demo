import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface MockReply {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
  // Wait this long before answering.
  delayMs?: number;
  // Cut the connection instead of answering.
  dropConnection?: boolean;
}

export interface MockServer {
  url: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

// A real HTTP server on a free local port, so client code is tested over an actual connection.
export async function startMockServer(reply: (request: RecordedRequest) => MockReply): Promise<MockServer> {
  const requests: RecordedRequest[] = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];

    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const recorded: RecordedRequest = {
        method: req.method ?? '',
        path: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };

      requests.push(recorded);

      const answer = reply(recorded);

      const send = () => {
        if (answer.dropConnection) {
          req.socket.destroy();
          return;
        }

        const body = answer.json !== undefined ? JSON.stringify(answer.json) : (answer.text ?? '');
        const contentType = answer.json !== undefined ? { 'Content-Type': 'application/json' } : {};

        res.writeHead(answer.status ?? 200, { ...contentType, ...answer.headers });
        res.end(body);
      };

      if (answer.delayMs) {
        setTimeout(send, answer.delayMs);
      } else {
        send();
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}