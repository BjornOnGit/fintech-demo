import { afterEach, describe, expect, it, vi } from 'vitest';
import { WalletNetworkError } from '../src/clients/walletClient';
import { RECIPIENT, SENDER, makeFakes, send } from './helpers/ussdFakes';

const CONFIRM = '2*08099999999*5000*1';

describe('POST /ussd: a duplicate confirm callback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('moves the money once and gives the same answer both times', async () => {
    const fakes = makeFakes();

    const first = await send(fakes, CONFIRM);
    const second = await send(fakes, CONFIRM);

    expect(first.text).toBe('END Transfer successful');
    expect(second.text).toBe(first.text);
    expect(second.status).toBe(first.status);
    expect(second.headers['content-type']).toBe(first.headers['content-type']);

    expect(fakes.wallet.transfer).toHaveBeenCalledTimes(1);
    // The two lookups (sender and recipient) happened for the first callback only.
    expect(fakes.wallet.getAccountByOwner).toHaveBeenCalledTimes(2);
  });

  it('gives the same answer however many times the callback repeats', async () => {
    const fakes = makeFakes();

    const answers: string[] = [];
    for (let i = 0; i < 5; i++) {
      answers.push((await send(fakes, CONFIRM)).text);
    }

    expect(new Set(answers)).toEqual(new Set(['END Transfer successful']));
    expect(fakes.wallet.transfer).toHaveBeenCalledTimes(1);
  });

  it('repeats an answer that was not a success too', async () => {
    const fakes = makeFakes({ accounts: { '08031234567': SENDER } });

    const first = await send(fakes, CONFIRM);
    const second = await send(fakes, CONFIRM);

    expect(first.text).toBe('END Recipient not found');
    expect(second.text).toBe('END Recipient not found');
    // The second callback did not look anything up again.
    expect(fakes.wallet.getAccountByOwner).toHaveBeenCalledTimes(2);
    expect(fakes.wallet.transfer).not.toHaveBeenCalled();
  });

  it('keeps sessions apart: a different session confirms for itself', async () => {
    const fakes = makeFakes();

    const a = await send(fakes, CONFIRM, 'session-a');
    const b = await send(fakes, CONFIRM, 'session-b');

    expect(a.text).toBe('END Transfer successful');
    expect(b.text).toBe('END Transfer successful');
    expect(fakes.wallet.transfer).toHaveBeenCalledTimes(2);
    expect(fakes.wallet.transfer.mock.calls.map(([input]) => input.reference)).toEqual([
      'ussd-session-a-transfer',
      'ussd-session-b-transfer',
    ]);
  });

  it('stores the answer under the session\'s confirm step, with the same ttl as the key', async () => {
    const fakes = makeFakes();

    await send(fakes, CONFIRM, 'ATUid_session-42');

    expect(fakes.sessions.set).toHaveBeenCalledTimes(1);
    expect(fakes.sessions.set).toHaveBeenCalledWith(
      'ATUid_session-42:confirm',
      { response: 'END Transfer successful' },
      120,
    );
  });

  it('does not store an answer for a callback that was refused as a duplicate', async () => {
    const fakes = makeFakes();

    await send(fakes, CONFIRM);
    await send(fakes, CONFIRM);

    expect(fakes.sessions.set).toHaveBeenCalledTimes(1);
  });

  it('answers a duplicate that arrives while the first is still being processed', async () => {
    // The key is claimed but no answer has been stored yet.
    const fakes = makeFakes({ acquire: false });

    const res = await send(fakes, CONFIRM);

    expect(res.status).toBe(200);
    expect(res.text).toBe('END Request already received');
    expect(fakes.wallet.getAccountByOwner).not.toHaveBeenCalled();
    expect(fakes.wallet.transfer).not.toHaveBeenCalled();
  });

  it('does not turn a completed transfer into an error when the answer cannot be stored', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakes = makeFakes();
    fakes.sessions.set.mockRejectedValue(new Error('Redis is down'));

    const res = await send(fakes, CONFIRM);

    expect(res.status).toBe(200);
    expect(res.text).toBe('END Transfer successful');
    expect(fakes.wallet.transfer).toHaveBeenCalledTimes(1);

    // The problem is logged, without the customer's phone number.
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorLog.mock.calls)).toContain('Redis is down');
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('08031234567');
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('2348031234567');
  });

  it('stores nothing when the wallet call fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakes = makeFakes();
    fakes.wallet.transfer.mockRejectedValue(new WalletNetworkError('Could not reach the wallet: ECONNREFUSED.'));

    const res = await send(fakes, CONFIRM);

    expect(res.text).toBe('END Service unavailable, try again');
    expect(fakes.sessions.set).not.toHaveBeenCalled();
  });

  it('does not store anything before the customer confirms', async () => {
    const fakes = makeFakes();

    await send(fakes, '2*08099999999*5000');
    await send(fakes, '2*08099999999*5000*2');

    expect(fakes.sessions.set).not.toHaveBeenCalled();
    expect(fakes.sessions.get).not.toHaveBeenCalled();
    expect(RECIPIENT.ownerRef).toBe('08099999999');
  });
});