import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { WalletAccount } from '../src/clients/walletClient';
import { transferFlow } from '../src/menu/transferFlow';

const RECIPIENT = '08031234567';
const ASK_AMOUNT = 'CON Enter amount';
const INVALID_AMOUNT = 'CON Invalid amount. Enter amount';

const confirmation = (amount: string, recipient = RECIPIENT) => `CON Send ${amount} to ${recipient}?\n1. Yes\n2. No`;

describe('transferFlow: the amount', () => {
  it('asks for the amount once the recipient is valid', () => {
    expect(transferFlow(`2*${RECIPIENT}`)).toBe(ASK_AMOUNT);
  });

  it.each([
    ['1', 'N1.00'],
    ['500', 'N500.00'],
    ['5000', 'N5,000.00'],
    ['1000000', 'N1,000,000.00'],
    ['90071992547409', 'N90,071,992,547,409.00'],
  ])('accepts %s naira and asks for confirmation', (amount, shown) => {
    expect(transferFlow(`2*${RECIPIENT}*${amount}`)).toBe(confirmation(shown));
  });

  it.each([
    ['zero', '0'],
    ['several zeros', '000'],
    ['negative', '-5'],
    ['negative and large', '-100000'],
    ['not a number', 'abc'],
    ['a number with a letter', '50a'],
    ['a decimal', '10.5'],
    ['a decimal comma', '10,5'],
    ['a thousands separator', '1,000'],
    ['containing a space', '5 000'],
    ['with a plus sign', '+500'],
    ['with a leading zero', '0500'],
    ['in exponent form', '1e3'],
    ['empty', ''],
    ['too large to hold in kobo', '90071992547410'],
    ['absurdly large', '99999999999999999999999'],
  ])('asks again when the amount is %s', (_name, amount) => {
    expect(transferFlow(`2*${RECIPIENT}*${amount}`)).toBe(INVALID_AMOUNT);
  });

  it('counts a retry after a wrong amount, because the telco keeps every entry in the text', () => {
    expect(transferFlow(`2*${RECIPIENT}*0*5000`)).toBe(confirmation('N5,000.00'));
    expect(transferFlow(`2*${RECIPIENT}*0*abc*-3*250`)).toBe(confirmation('N250.00'));
  });

  it('keeps asking while every amount is wrong', () => {
    expect(transferFlow(`2*${RECIPIENT}*0*abc`)).toBe(INVALID_AMOUNT);
  });

  it('handles a wrong recipient followed by a wrong amount and then right ones', () => {
    expect(transferFlow('2*0803*08031234567*0*750')).toBe(confirmation('N750.00'));
  });
});

describe('POST /ussd at the amount step', () => {
  const ussd = (text: string) => {
    const wallet = { getAccountByOwner: vi.fn(async (_phone: string): Promise<WalletAccount | null> => null) };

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

  it.each([
    [`2*${RECIPIENT}`, ASK_AMOUNT],
    [`2*${RECIPIENT}*5000`, confirmation('N5,000.00')],
    [`2*${RECIPIENT}*0`, INVALID_AMOUNT],
    [`2*${RECIPIENT}*-5`, INVALID_AMOUNT],
    [`2*${RECIPIENT}*abc`, INVALID_AMOUNT],
    [`2*${RECIPIENT}*0*5000`, confirmation('N5,000.00')],
  ])('for the text "%s" answers "%s"', async (text, expected) => {
    const { response, wallet } = ussd(text);

    const res = await response;

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe(expected);
    // Nothing is looked up or sent until the customer confirms.
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
  });
});