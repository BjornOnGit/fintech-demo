import { afterEach, describe, expect, it, vi } from 'vitest';
import { WalletNetworkError, WalletRequestError, WalletTimeoutError } from '../src/clients/walletClient';
import { SENDER, makeFakes, send, ussd } from './helpers/ussdFakes';

const SUCCESS = 'END Order received. Units will be allocated once the NAV is published.';

describe('POST /ussd: confirming a fund purchase', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('places the order once, with a reference built from the session id', async () => {
    const { res, wallet } = await ussd('3*1000*1');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe(SUCCESS);

    expect(wallet.subscribeFund).toHaveBeenCalledTimes(1);
    expect(wallet.subscribeFund).toHaveBeenCalledWith({
      accountId: SENDER.id,
      fundCode: 'DEMO-MMF',
      amountMinor: 100000,
      reference: 'ussd-ATUid_1-fund',
    });
    expect(wallet.transfer).not.toHaveBeenCalled();
  });

  it.each([
    ['1', 100],
    ['250', 25000],
    ['5000', 500000],
    ['90071992547409', 9007199254740900],
  ])('sends %s naira to the wallet as %s kobo', async (naira, kobo) => {
    const { wallet } = await ussd(`3*${naira}*1`);

    expect(wallet.subscribeFund.mock.calls[0][0].amountMinor).toBe(kobo);
    expect(Number.isInteger(wallet.subscribeFund.mock.calls[0][0].amountMinor)).toBe(true);
  });

  it("finds only the caller's account, by the caller's number", async () => {
    const { wallet } = await ussd('3*1000*1');

    expect(wallet.getAccountByOwner.mock.calls.map(([phone]) => phone)).toEqual(['08031234567']);
  });

  it('claims the key for the session, with a ttl, before any wallet call', async () => {
    const { wallet, dedupe } = await ussd('3*1000*1', {}, 'ATUid_session-42');

    expect(dedupe.acquire).toHaveBeenCalledTimes(1);
    expect(dedupe.acquire).toHaveBeenCalledWith('ussd-ATUid_session-42-fund', 120);

    const claimedAt = dedupe.acquire.mock.invocationCallOrder[0];
    expect(claimedAt).toBeLessThan(wallet.getAccountByOwner.mock.invocationCallOrder[0]);
    expect(claimedAt).toBeLessThan(wallet.subscribeFund.mock.invocationCallOrder[0]);

    expect(wallet.subscribeFund.mock.calls[0][0].reference).toBe('ussd-ATUid_session-42-fund');
  });

  it('reads the answer after retries, because the telco keeps every entry in the text', async () => {
    const { res, wallet } = await ussd('3*abc*0*1000*x*1');

    expect(res.text).toBe(SUCCESS);
    expect(wallet.subscribeFund).toHaveBeenCalledTimes(1);
    expect(wallet.subscribeFund.mock.calls[0][0]).toMatchObject({ amountMinor: 100000 });
  });

  it.each([
    ['at the amount step', '3'],
    ['after an invalid amount', '3*abc'],
    ['before the customer answers', '3*1000'],
    ['when the customer cancels', '3*1000*2'],
    ['when the answer is neither 1 nor 2', '3*1000*5'],
  ])('does not claim the key or call the wallet %s', async (_name, text) => {
    const { wallet, dedupe } = await ussd(text);

    expect(dedupe.acquire).not.toHaveBeenCalled();
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
    expect(wallet.subscribeFund).not.toHaveBeenCalled();
  });

  it('does not place the order again when the key is already claimed (a duplicate callback)', async () => {
    const { res, wallet } = await ussd('3*1000*1', { acquire: false });

    expect(res.status).toBe(200);
    expect(res.text).toMatch(/^END /);
    expect(res.text).not.toBe(SUCCESS);
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
    expect(wallet.subscribeFund).not.toHaveBeenCalled();
  });

  it('gives a repeated callback the same answer and places only one order', async () => {
    const fakes = makeFakes();

    const first = await send(fakes, '3*1000*1');
    const second = await send(fakes, '3*1000*1');

    expect(first.text).toBe(SUCCESS);
    expect(second.text).toBe(SUCCESS);
    expect(fakes.wallet.subscribeFund).toHaveBeenCalledTimes(1);
  });

  it('says so when the caller has no account, and places no order', async () => {
    const { res, wallet } = await ussd('3*1000*1', { accounts: {} });

    expect(res.text).toBe('END No account found for this number');
    expect(wallet.subscribeFund).not.toHaveBeenCalled();
  });

  it('answers "Insufficient funds" when the wallet refuses for that reason, and remembers it', async () => {
    const fakes = makeFakes();
    fakes.wallet.subscribeFund.mockRejectedValue(
      new WalletRequestError(422, { message: 'Insufficient funds.', code: 'insufficient_funds' }),
    );

    const first = await send(fakes, '3*1000*1');
    const second = await send(fakes, '3*1000*1');

    expect(first.text).toBe('END Insufficient funds');
    expect(second.text).toBe('END Insufficient funds');
    expect(fakes.wallet.subscribeFund).toHaveBeenCalledTimes(1);
  });

  it('answers that the fund is not available when the wallet says it is inactive, and remembers it', async () => {
    const fakes = makeFakes();
    fakes.wallet.subscribeFund.mockRejectedValue(
      new WalletRequestError(422, { message: 'This fund is not accepting orders.', code: 'fund_inactive' }),
    );

    const first = await send(fakes, '3*1000*1');
    const second = await send(fakes, '3*1000*1');

    expect(first.text).toBe('END This fund is not available right now');
    expect(second.text).toBe('END This fund is not available right now');
    expect(fakes.wallet.subscribeFund).toHaveBeenCalledTimes(1);
  });

  it('falls back to the generic answer for any other wallet refusal, and keeps the key', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakes = makeFakes();
    fakes.wallet.subscribeFund.mockRejectedValue(
      new WalletRequestError(404, { message: 'Fund not found.', code: 'fund_not_found' }),
    );

    const first = await send(fakes, '3*1000*1');
    const second = await send(fakes, '3*1000*1');

    expect(first.status).toBe(200);
    expect(first.text).toMatch(/^END /);
    expect(first.text).not.toBe(SUCCESS);
    expect(second.text).toBe('END Request already received');
    expect(fakes.wallet.subscribeFund).toHaveBeenCalledTimes(1);
  });

  it('releases the key when the wallet cannot be reached, so the same session can retry with the same reference', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakes = makeFakes();
    fakes.wallet.subscribeFund.mockRejectedValueOnce(new WalletNetworkError('Could not reach the wallet: ECONNREFUSED.'));

    const first = await send(fakes, '3*1000*1');
    const retry = await send(fakes, '3*1000*1');

    expect(first.text).toBe('END Service unavailable, try again');
    expect(retry.text).toBe(SUCCESS);
    expect(fakes.wallet.subscribeFund).toHaveBeenCalledTimes(2);
    expect(fakes.wallet.subscribeFund.mock.calls.map(([input]) => input.reference)).toEqual([
      'ussd-ATUid_1-fund',
      'ussd-ATUid_1-fund',
    ]);
  });

  it('says the status is unknown after a timeout, and lets the same session retry with the same reference', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakes = makeFakes();
    fakes.wallet.subscribeFund.mockRejectedValueOnce(new WalletTimeoutError('The wallet did not answer within 5000 ms.'));

    const first = await send(fakes, '3*1000*1');
    const retry = await send(fakes, '3*1000*1');

    expect(first.text).toBe('END Order status unknown. Check your balance before trying again');
    expect(retry.text).toBe(SUCCESS);
    expect(fakes.wallet.subscribeFund.mock.calls.map(([input]) => input.reference)).toEqual([
      'ussd-ATUid_1-fund',
      'ussd-ATUid_1-fund',
    ]);
  });
});