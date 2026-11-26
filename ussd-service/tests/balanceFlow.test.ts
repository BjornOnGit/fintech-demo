import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { WalletNetworkError, WalletServerError, type WalletAccount } from '../src/clients/walletClient';
import { balanceFlow } from '../src/menu/balanceFlow';

const account: WalletAccount = {
  id: '0194f3a2-7c1e-7d3a-9b5e-2f6a8c4d1e90',
  ownerRef: '08031234567',
  currency: 'NGN',
  balanceMinor: 250000,
};

/** A wallet client that finds this account, or none when `result` is null. */
function walletReturning(result: WalletAccount | null) {
  return { getAccountByOwner: vi.fn(async (_phone: string): Promise<WalletAccount | null> => result) };
}

/** A wallet client whose lookup always fails. */
function walletFailing(error: Error) {
  return {
    getAccountByOwner: vi.fn(async (_phone: string): Promise<WalletAccount | null> => {
      throw error;
    }),
  };
}

describe('balanceFlow', () => {
  it('shows the balance in naira', async () => {
    expect(await balanceFlow('08031234567', walletReturning(account))).toBe('END Your balance is N2,500.00');
  });

  it('shows a zero balance', async () => {
    const empty = { ...account, balanceMinor: 0 };

    expect(await balanceFlow('08031234567', walletReturning(empty))).toBe('END Your balance is N0.00');
  });

  it('shows kobo too', async () => {
    const odd = { ...account, balanceMinor: 123456789 };

    expect(await balanceFlow('08031234567', walletReturning(odd))).toBe('END Your balance is N1,234,567.89');
  });

  it('says so when there is no account for the number', async () => {
    expect(await balanceFlow('08031234567', walletReturning(null))).toBe('END No account found for this number');
  });

  it('looks the account up by the number in the local format', async () => {
    const wallet = walletReturning(account);

    await balanceFlow('+2348031234567', wallet);

    expect(wallet.getAccountByOwner).toHaveBeenCalledTimes(1);
    expect(wallet.getAccountByOwner).toHaveBeenCalledWith('08031234567');
  });

  it('lets a wallet failure through, for the route to turn into a message', async () => {
    const wallet = walletFailing(new WalletNetworkError('Could not reach the wallet: ECONNREFUSED.'));

    await expect(balanceFlow('08031234567', wallet)).rejects.toThrow(WalletNetworkError);
  });
});

describe('POST /ussd with text=1', () => {
  const ussd = (wallet: ReturnType<typeof walletReturning>, text: string, phoneNumber = '+2348031234567') =>
    request(createApp({ wallet }))
      .post('/ussd')
      .type('form')
      .send({ sessionId: 'ATUid_0f9a8b7c6d5e', serviceCode: '*384*123#', phoneNumber, text });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers with the balance', async () => {
    const wallet = walletReturning(account);

    const res = await ussd(wallet, '1');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe('END Your balance is N2,500.00');
    expect(wallet.getAccountByOwner).toHaveBeenCalledTimes(1);
    expect(wallet.getAccountByOwner).toHaveBeenCalledWith('08031234567');
  });

  it('answers with the "no account" message', async () => {
    const res = await ussd(walletReturning(null), '1');

    expect(res.status).toBe(200);
    expect(res.text).toBe('END No account found for this number');
  });

  it.each([
    ['the wallet cannot be reached', new WalletNetworkError('Could not reach the wallet: ECONNREFUSED.')],
    ['the wallet fails', new WalletServerError('The wallet answered with status 500.', 500, null)],
    ['something unexpected happens', new Error('boom')],
  ])('still answers with a USSD message when %s', async (_name, error) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await ussd(walletFailing(error), '1');

    // A telco needs a normal 200 with CON/END, never an error page.
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe('END Service unavailable, try again');

    // The failure is logged, without the customer's phone number.
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorLog.mock.calls)).toContain(error.message);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('2348031234567');
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('08031234567');
  });

  it('does not call the wallet for the main menu', async () => {
    const wallet = walletReturning(account);

    const res = await ussd(wallet, '');

    expect(res.text).toMatch(/^CON 1\. Balance/);
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
  });

  it.each(['1*5', '11', '1 ', '9', '3'])('does not look up a balance for the text "%s"', async (text) => {
    const wallet = walletReturning(account);

    const res = await ussd(wallet, text);

    expect(res.status).toBe(200);
    expect(res.text).not.toContain('Your balance');
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
  });
});