import request from 'supertest';
import { vi } from 'vitest';
import { createApp } from '../../src/app';
import type {
  WalletAccount,
  WalletFundOrder,
  WalletFundSubscriptionInput,
  WalletTransfer,
  WalletTransferInput,
} from '../../src/clients/walletClient';
import type { SessionData } from '../../src/session/redisSession';

export const SENDER: WalletAccount = {
  id: '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e01',
  ownerRef: '08031234567',
  currency: 'NGN',
  balanceMinor: 1_000_000,
};

export const RECIPIENT: WalletAccount = {
  id: '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e02',
  ownerRef: '08099999999',
  currency: 'NGN',
  balanceMinor: 0,
};

export interface FakeOptions {
  /** Force every claim of the confirm key to succeed (true) or fail (false). By default it behaves like Redis. */
  acquire?: boolean;
  accounts?: Record<string, WalletAccount>;
}

/** An in-memory wallet, dedupe guard and session store, with spies on every call. */
export function makeFakes(options: FakeOptions = {}) {
  const accounts = options.accounts ?? { '08031234567': SENDER, '08099999999': RECIPIENT };

  const wallet = {
    getAccountByOwner: vi.fn(async (phone: string): Promise<WalletAccount | null> => accounts[phone] ?? null),
    transfer: vi.fn(
      async (input: WalletTransferInput): Promise<WalletTransfer> => ({
        id: '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e99',
        reference: input.reference,
        type: 'internal',
        status: 'success',
        fromAccountId: input.from,
        toAccountId: input.to,
        amountMinor: input.amount,
      }),
    ),
    subscribeFund: vi.fn(
      async (input: WalletFundSubscriptionInput): Promise<WalletFundOrder> => ({
        id: '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e98',
        reference: input.reference,
        fundCode: input.fundCode,
        accountId: input.accountId,
        type: 'subscription',
        status: 'pending',
        amountMinor: input.amountMinor,
        units: null,
        orderDate: '2026-12-01',
      }),
    ),
  };

  const claimed = new Set<string>();
  const dedupe = {
    acquire: vi.fn(async (key: string, _ttlSeconds: number): Promise<boolean> => {
      if (options.acquire !== undefined) {
        return options.acquire;
      }

      if (claimed.has(key)) {
        return false;
      }

      claimed.add(key);

      return true;
    }),
    release: vi.fn(async (key: string): Promise<void> => {
      claimed.delete(key);
    }),
  };

  const stored = new Map<string, SessionData>();
  const sessions = {
    get: vi.fn(async (id: string): Promise<SessionData | null> => stored.get(id) ?? null),
    set: vi.fn(async (id: string, data: SessionData, _ttlSeconds?: number): Promise<void> => {
      stored.set(id, data);
    }),
  };

  return { wallet, dedupe, sessions };
}

export type Fakes = ReturnType<typeof makeFakes>;

/** Send one USSD request from +2348031234567 to an app built on these fakes. */
export function send(fakes: Fakes, text: string, sessionId = 'ATUid_1') {
  return request(createApp({ wallet: fakes.wallet, transfers: fakes }))
    .post('/ussd')
    .type('form')
    .send({ sessionId, serviceCode: '*384*123#', phoneNumber: '+2348031234567', text });
}

/** Build fresh fakes, send one request, and return the answer together with the fakes. */
export async function ussd(text: string, options: FakeOptions = {}, sessionId = 'ATUid_1') {
  const fakes = makeFakes(options);
  const res = await send(fakes, text, sessionId);

  return { res, ...fakes };
}