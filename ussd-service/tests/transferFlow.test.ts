import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { WalletAccount } from '../src/clients/walletClient';
import { transferFlow } from '../src/menu/transferFlow';

const ASK_RECIPIENT = 'CON Enter recipient number';
const INVALID_RECIPIENT = 'CON Invalid number. Enter recipient number';
const ASK_AMOUNT = 'CON Enter amount';

describe('transferFlow: the recipient', () => {
  it('asks for the recipient number when the customer picks "2. Transfer"', () => {
    expect(transferFlow('2')).toBe(ASK_RECIPIENT);
  });

  it.each(['', '1', '3', '9', '22', '12', ' 2', '2 ', 'two'])(
    'has nothing to say for the text "%s", which is not the start of a transfer',
    (text) => {
      expect(transferFlow(text)).toBeNull();
    },
  );

  it.each(['08031234567', '07012345678', '09099999999', '00000000000'])(
    'accepts the 11-digit number %s and asks for the amount',
    (number) => {
      expect(transferFlow(`2*${number}`)).toBe(ASK_AMOUNT);
    },
  );

  it.each([
    ['10 digits', '0803123456'],
    ['12 digits', '080312345678'],
    ['not starting with 0', '18031234567'],
    ['in international format with a plus', '+2348031234567'],
    ['in international format', '2348031234567'],
    ['containing a letter', '0803123456a'],
    ['containing spaces', '0803 123 4567'],
    ['containing a hyphen', '0803-123-4567'],
    ['not a number', 'abc'],
    ['empty', ''],
  ])('asks again when the recipient is %s', (_name, number) => {
    expect(transferFlow(`2*${number}`)).toBe(INVALID_RECIPIENT);
  });

  it('counts a retry after a wrong number, because the telco keeps every entry in the text', () => {
    expect(transferFlow('2*0803*08031234567')).toBe(ASK_AMOUNT);
    expect(transferFlow('2*0803*abc*08031234567')).toBe(ASK_AMOUNT);
  });

  it('keeps asking while every entry is wrong', () => {
    expect(transferFlow('2*0803*abc')).toBe(INVALID_RECIPIENT);
    expect(transferFlow('2*0803*abc*')).toBe(INVALID_RECIPIENT);
  });
});

describe('POST /ussd in the transfer flow', () => {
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
    ['2', ASK_RECIPIENT],
    ['2*08031234567', ASK_AMOUNT],
    ['2*0803', INVALID_RECIPIENT],
    ['2*0803*08031234567', ASK_AMOUNT],
  ])('for the text "%s" answers "%s"', async (text, expected) => {
    const { response, wallet } = ussd(text);

    const res = await response;

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe(expected);
    // Nothing is looked up or sent until the customer confirms.
    expect(wallet.getAccountByOwner).not.toHaveBeenCalled();
  });

  it('still shows the main menu for an empty text', async () => {
    const { response } = ussd('');

    expect((await response).text).toBe('CON 1. Balance\n2. Transfer\n3. Buy units');
  });
});