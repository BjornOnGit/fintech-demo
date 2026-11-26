import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WalletNetworkError,
  WalletRequestError,
  WalletServerError,
  WalletTimeoutError,
} from '../src/clients/walletClient';
import { SENDER, makeFakes, send } from './helpers/ussdFakes';

const CONFIRM = '2*08099999999*5000*1';
const KEY = 'ATUid_1:confirm';

const insufficientFunds = () =>
  new WalletRequestError(422, { message: 'Insufficient funds.', code: 'insufficient_funds' });
const unreachable = () => new WalletNetworkError('Could not reach the wallet: ECONNREFUSED.');
const timedOut = () => new WalletTimeoutError('The wallet did not answer within 5000 ms.');

describe('POST /ussd: when the transfer fails', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('insufficient funds', () => {
    it('answers "END Insufficient funds"', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValue(insufficientFunds());

      const res = await send(fakes, CONFIRM);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/plain/);
      expect(res.text).toBe('END Insufficient funds');
    });

    it('remembers the answer and keeps the key, so a repeat gets the same answer without calling the wallet', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValue(insufficientFunds());

      const first = await send(fakes, CONFIRM);
      const second = await send(fakes, CONFIRM);

      expect(second.text).toBe(first.text);
      expect(fakes.wallet.transfer).toHaveBeenCalledTimes(1);
      expect(fakes.dedupe.release).not.toHaveBeenCalled();
      expect(fakes.sessions.set).toHaveBeenCalledWith(KEY, { response: 'END Insufficient funds' }, 120);
    });

    it('does not mistake another refusal for insufficient funds', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValue(
        new WalletRequestError(422, { message: 'The to account id must be different.' }),
      );

      const res = await send(fakes, CONFIRM);

      expect(res.text).not.toBe('END Insufficient funds');
    });
  });

  describe('the wallet cannot be reached', () => {
    it('answers "END Service unavailable, try again", releases the key and stores nothing', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValue(unreachable());

      const res = await send(fakes, CONFIRM);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/plain/);
      expect(res.text).toBe('END Service unavailable, try again');

      expect(fakes.dedupe.release).toHaveBeenCalledTimes(1);
      expect(fakes.dedupe.release).toHaveBeenCalledWith(KEY);
      expect(fakes.sessions.set).not.toHaveBeenCalled();
    });

    it('logs the failure, without the customer\'s phone number', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValue(unreachable());

      await send(fakes, CONFIRM);

      const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
      expect(vi.mocked(console.error)).toHaveBeenCalledTimes(1);
      expect(logged).toContain('ECONNREFUSED');
      expect(logged).not.toContain('08031234567');
      expect(logged).not.toContain('2348031234567');
    });

    it('lets a retry of the same session run again, with the same reference', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValueOnce(unreachable());

      const first = await send(fakes, CONFIRM);
      const retry = await send(fakes, CONFIRM);
      const repeat = await send(fakes, CONFIRM);

      expect(first.text).toBe('END Service unavailable, try again');
      expect(retry.text).toBe('END Transfer successful');
      // Once it has succeeded, further repeats get the stored answer and do not call the wallet.
      expect(repeat.text).toBe('END Transfer successful');

      expect(fakes.wallet.transfer).toHaveBeenCalledTimes(2);
      expect(fakes.wallet.transfer.mock.calls.map(([input]) => input.reference)).toEqual([
        'ussd-ATUid_1-transfer',
        'ussd-ATUid_1-transfer',
      ]);
    });

    it('still answers when the key cannot be released', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValue(unreachable());
      fakes.dedupe.release.mockRejectedValue(new Error('Redis is down'));

      const res = await send(fakes, CONFIRM);

      expect(res.status).toBe(200);
      expect(res.text).toBe('END Service unavailable, try again');
      expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain('Redis is down');
    });
  });

  describe('the wallet is too slow', () => {
    it('does not tell the customer to simply try again, because the transfer may have gone through', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValue(timedOut());

      const res = await send(fakes, CONFIRM);

      expect(res.status).toBe(200);
      expect(res.text).toBe('END Transfer status unknown. Check your balance before trying again');
      expect(res.text).not.toContain('Service unavailable');
    });

    it('releases the key and stores nothing, so a retry of the same session can settle it', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValueOnce(timedOut());

      await send(fakes, CONFIRM);
      const retry = await send(fakes, CONFIRM);

      expect(fakes.dedupe.release).toHaveBeenCalledWith(KEY);
      expect(retry.text).toBe('END Transfer successful');
      expect(fakes.wallet.transfer.mock.calls.map(([input]) => input.reference)).toEqual([
        'ussd-ATUid_1-transfer',
        'ussd-ATUid_1-transfer',
      ]);
    });
  });

  describe('a customer sending money to their own number', () => {
    it('says so, without calling the wallet, and remembers the answer', async () => {
      const fakes = makeFakes({ accounts: { '08031234567': SENDER } });

      const res = await send(fakes, '2*08031234567*5000*1');

      expect(res.text).toBe('END You cannot send money to yourself');
      expect(fakes.wallet.transfer).not.toHaveBeenCalled();
      expect(fakes.sessions.set).toHaveBeenCalledWith(
        KEY,
        { response: 'END You cannot send money to yourself' },
        120,
      );
    });
  });

  describe('any other failure', () => {
    it('still answers with a USSD message', async () => {
      const fakes = makeFakes();
      fakes.wallet.transfer.mockRejectedValue(new WalletServerError('The wallet answered with status 500.', 500, null));

      const res = await send(fakes, CONFIRM);

      expect(res.status).toBe(200);
      expect(res.text).toBe('END Service unavailable, try again');
    });
  });
});