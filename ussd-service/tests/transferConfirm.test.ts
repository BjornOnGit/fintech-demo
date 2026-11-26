import { afterEach, describe, expect, it, vi } from 'vitest';
import { WalletNetworkError } from '../src/clients/walletClient';
import { RECIPIENT, SENDER, makeFakes, send, ussd } from './helpers/ussdFakes';

describe('POST /ussd: confirming a transfer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('moves the money once, with a reference built from the session id', async () => {
    const { res, wallet } = await ussd('2*08099999999*5000*1');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe('END Transfer successful');

    expect(wallet.transfer).toHaveBeenCalledTimes(1);
    expect(wallet.transfer).toHaveBeenCalledWith({
      from: SENDER.id,
      to: RECIPIENT.id,
      amount: 500000,
      reference: 'ussd-ATUid_1-transfer',
    });
  });

  it.each([
    ['1', 100],
    ['250', 25000],
    ['5000', 500000],
    ['90071992547409', 9007199254740900],
  ])('sends %s naira to the wallet as %s kobo', async (naira, kobo) => {
    const { wallet } = await ussd(`2*08099999999*${naira}*1`);

    expect(wallet.transfer.mock.calls[0][0].amount).toBe(kobo);
    expect(Number.isInteger(wallet.transfer.mock.calls[0][0].amount)).toBe(true);
  });

  it('finds the sender by the caller\'s number and the recipient by the number typed in', async () => {
    const { wallet } = await ussd('2*08099999999*5000*1');

    expect(wallet.getAccountByOwner.mock.calls.map(([phone]) => phone)).toEqual(['08031234567', '08099999999']);
  });

  it('claims the confirm key for the session, with a ttl, before any wallet call', async () => {
    const { wallet, dedupe } = await ussd('2*08099999999*5000*1', {}, 'ATUid_session-42');

    expect(dedupe.acquire).toHaveBeenCalledTimes(1);
    expect(dedupe.acquire).toHaveBeenCalledWith('ATUid_session-42:confirm', 120);

    const claimedAt = dedupe.acquire.mock.invocationCallOrder[0];
    expect(claimedAt).toBeLessThan(wallet.getAccountByOwner.mock.invocationCallOrder[0]);
    expect(claimedAt).toBeLessThan(wallet.transfer.mock.invocationCallOrder[0]);

    expect(wallet.transfer.mock.calls[0][0].reference).toBe('ussd-ATUid_session-42-transfer');
  });

  it('reads the answer after retries, because the telco keeps every entry in the text', async () => {
    const { res, wallet } = await ussd('2*0803*08099999999*0*5000*x*1');

    expect(res.text).toBe('END Transfer successful');
    expect(wallet.transfer).toHaveBeenCalledTimes(1);
    expect(wallet.transfer.mock.calls[0][0]).toMatchObject({ to: RECIPIENT.id, amount: 500000 });
  });

  it.each([
    ['before the customer answers', '2*08099999999*5000'],
    ['when the customer cancels', '2*08099999999*5000*2'],
    ['at the amount step', '2*08099999999'],
    ['at the recipient step', '2'],
  ])('does not claim the key or call the wallet %s', async (_name, text) => {
    const { wallet, dedupe } = await ussd(text);

    expect(dedupe.acquire).not.toHaveBeenCalled();
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
    expect(wallet.transfer).not.toHaveBeenCalled();
  });

  it('does not move the money again when the key is already claimed (a duplicate callback)', async () => {
    const { res, wallet } = await ussd('2*08099999999*5000*1', { acquire: false });

    expect(res.status).toBe(200);
    expect(res.text).toMatch(/^END /);
    expect(res.text).not.toBe('END Transfer successful');
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
    expect(wallet.transfer).not.toHaveBeenCalled();
  });

  it('says so when the sender has no account, and moves nothing', async () => {
    const { res, wallet } = await ussd('2*08099999999*5000*1', { accounts: { '08099999999': RECIPIENT } });

    expect(res.text).toBe('END No account found for this number');
    expect(wallet.transfer).not.toHaveBeenCalled();
  });

  it('says so when the recipient has no account, and moves nothing', async () => {
    const { res, wallet } = await ussd('2*08099999999*5000*1', { accounts: { '08031234567': SENDER } });

    expect(res.text).toBe('END Recipient not found');
    expect(wallet.transfer).not.toHaveBeenCalled();
  });

  it('still answers with a USSD message when the wallet cannot be reached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakes = makeFakes();
    fakes.wallet.transfer.mockRejectedValue(new WalletNetworkError('Could not reach the wallet: ECONNREFUSED.'));

    const res = await send(fakes, '2*08099999999*5000*1');

    expect(res.status).toBe(200);
    expect(res.text).toBe('END Service unavailable, try again');
  });
});