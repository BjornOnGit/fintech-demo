import express from 'express';
import type { MenuDependencies } from './menu';
import { createUssdRouter } from './routes/ussd';

/** Stands in for a dependency that an app was built without, which only tests do. Any use fails loudly. */
const notConfigured = (what: string) => () => Promise.reject(new Error(`${what} is not configured.`));

const noWallet: MenuDependencies['wallet'] = {
  getAccountByOwner: notConfigured('The wallet client'),
};

const noTransfers: MenuDependencies['transfers'] = {
  wallet: {
    getAccountByOwner: notConfigured('The wallet client'),
    transfer: notConfigured('The wallet client'),
    subscribeFund: notConfigured('The wallet client'),
  },
  dedupe: { acquire: notConfigured('The dedupe guard'), release: notConfigured('The dedupe guard') },
  sessions: { get: notConfigured('The session store'), set: notConfigured('The session store') },
};

/**
 * Build the Express app. It is separate from server.ts so tests can use it without opening a port.
 * Tests that never reach a dependency can leave it out.
 */
export function createApp(deps: Partial<MenuDependencies> = {}): express.Express {
  const app = express();

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use(
    '/ussd',
    createUssdRouter({
      wallet: deps.wallet ?? noWallet,
      transfers: deps.transfers ?? noTransfers,
    }),
  );

  return app;
}