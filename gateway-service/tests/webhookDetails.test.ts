import { describe, expect, it } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';

const providers = [
  {
    name: 'MockPayA',
    adapter: new MockPayA(),
    fields: { id: 'event_id', ref: 'ref', amount: 'amount', currency: 'currency', state: 'state' },
    state: 'SUCCESSFUL',
    status: 'success',
    unknownState: 'BOGUS',
  },
  {
    name: 'MockPayB',
    adapter: new MockPayB(),
    fields: { id: 'id', ref: 'txnId', amount: 'amt', currency: 'ccy', state: 'code' },
    state: '01',
    status: 'failed',
    unknownState: '99',
  },
];

describe.each(providers)('$name readWebhook', ({ adapter, fields, state, status, unknownState }) => {
  const body = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      [fields.id]: 'evt-1',
      [fields.ref]: 'fund-1',
      [fields.amount]: 100000,
      [fields.currency]: 'NGN',
      [fields.state]: state,
      ...overrides,
    });

  it('reads the amount, currency and status from its own field names', () => {
    expect(adapter.readWebhook(body())).toEqual({
      amountMinor: 100000,
      currency: 'NGN',
      status,
      providerStatus: state,
    });
  });

  it.each([
    ['missing', undefined],
    ['zero', 0],
    ['negative', -1],
    ['fractional', 10.5],
    ['text', '100000'],
    ['too large to hold exactly', 2 ** 53],
  ])('throws when the amount is %s', (_name, amount) => {
    expect(() => adapter.readWebhook(body({ [fields.amount]: amount }))).toThrow(`"${fields.amount}"`);
  });

  it.each([
    ['missing', undefined],
    ['lowercase', 'ngn'],
    ['two letters', 'NG'],
    ['a number', 566],
  ])('throws when the currency is %s', (_name, currency) => {
    expect(() => adapter.readWebhook(body({ [fields.currency]: currency }))).toThrow(`"${fields.currency}"`);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
  ])('throws when the status is %s', (_name, value) => {
    expect(() => adapter.readWebhook(body({ [fields.state]: value }))).toThrow(`"${fields.state}"`);
  });

  it('throws when the provider status is one it does not know', () => {
    expect(() => adapter.readWebhook(body({ [fields.state]: unknownState }))).toThrow('unknown');
  });

  it.each([
    ['not json', 'not valid JSON'],
    ['', 'not valid JSON'],
    ['[]', 'not a JSON object'],
    ['null', 'not a JSON object'],
  ])('throws for a body that is %j', (raw, message) => {
    expect(() => adapter.readWebhook(raw)).toThrow(message);
  });
});

describe('the two providers use different shapes', () => {
  it('MockPayA does not read MockPayB field names, and the other way round', () => {
    const forA = JSON.stringify({ event_id: 'evt-1', ref: 'fund-1', state: 'SUCCESSFUL', amount: 100000, currency: 'NGN' });
    const forB = JSON.stringify({ id: 'evt-1', txnId: 'fund-1', code: '00', amt: 100000, ccy: 'NGN' });

    expect(new MockPayA().readWebhook(forA).status).toBe('success');
    expect(new MockPayB().readWebhook(forB).status).toBe('success');
    expect(() => new MockPayA().readWebhook(forB)).toThrow('no usable');
    expect(() => new MockPayB().readWebhook(forA)).toThrow('no usable');
  });
});