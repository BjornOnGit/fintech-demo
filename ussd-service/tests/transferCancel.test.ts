import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { WalletAccount } from '../src/clients/walletClient';
import { transferFlow } from '../src/menu/transferFlow';

const RECIPIENT = '08031234567';
const CANCELLED = 'END Transfer cancelled';

describe('transferFlow: cancel', () => {
  it('ends the session when the customer answers 2 at the confirmation', () => {
    expect(transferFlow(`2*${RECIPIENT}*5000*2`)).toBe(CANCELLED);
  });

  it('uses END, because the session is over', () => {
    expect(transferFlow(`2*${RECIPIENT}*5000*2`)).toMatch(/^END /);
  });

  it('cancels after retries, because the telco keeps every entry in the text', () => {
    expect(transferFlow(`2*0803*${RECIPIENT}*0*5000*2`)).toBe(CANCELLED);
    expect(transferFlow(`2*${RECIPIENT}*5000*x*2`)).toBe(CANCELLED);
    expect(transferFlow(`2*${RECIPIENT}*5000*3*abc*2`)).toBe(CANCELLED);
  });

  it('reads a 2 at the amount step as an amount of 2 naira, not as a cancel', () => {
    expect(transferFlow(`2*${RECIPIENT}*2`)).toBe(`CON Send N2.00 to ${RECIPIENT}?\n1. Yes\n2. No`);
  });

  it('reads a 2 at the recipient step as a wrong number, not as a cancel', () => {
    expect(transferFlow('2*2')).toBe('CON Invalid number. Enter recipient number');
  });

  it('does not cancel when the customer has not answered yet', () => {
    expect(transferFlow(`2*${RECIPIENT}*5000`)).not.toBe(CANCELLED);
  });

  it('does not cancel when the customer answers 1', () => {
    expect(transferFlow(`2*${RECIPIENT}*5000*1`)).not.toBe(CANCELLED);
  });
});

describe('POST /ussd: cancelling a transfer', () => {
  const ussd = (text: string) => {
    // The transfer spy is not part of the app's wallet type yet (T61 adds it), but it is passed
    // anyway so that this test keeps guarding the money call once it exists.
    const wallet = {
      getAccountByOwner: vi.fn(async (_phone: string): Promise<WalletAccount | null> => null),
      transfer: vi.fn(),
    };

    const response = request(createApp({ wallet }))
      .post('/ussd')
      .type('form')
      .send({
        sessionId: 'ATUid_0f9a8b7c6d5e',
        serviceCode: '*384*123#',
        phoneNumber: '+2348031234567',
        text,
      });

    return { response, wallet };
  };

  it('answers "END Transfer cancelled" and does not call the wallet at all', async () => {
    const { response, wallet } = ussd(`2*${RECIPIENT}*5000*2`);

    const res = await response;

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe(CANCELLED);
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
    expect(wallet.transfer).not.toHaveBeenCalled();
  });

  it('does not call the wallet when the customer cancels after a retry', async () => {
    const { response, wallet } = ussd(`2*${RECIPIENT}*0*5000*2`);

    expect((await response).text).toBe(CANCELLED);
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
    expect(wallet.transfer).not.toHaveBeenCalled();
  });
});