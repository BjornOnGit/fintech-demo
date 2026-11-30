import { describe, expect, it } from 'vitest';
import { MockPayA } from '../src/adapters/MockPayA';
import { MockPayB } from '../src/adapters/MockPayB';

const providers = [
  { name: 'MockPayA', adapter: new MockPayA(), idField: 'event_id', referenceField: 'ref' },
  { name: 'MockPayB', adapter: new MockPayB(), idField: 'id', referenceField: 'txnId' },
];

describe.each(providers)('$name parseWebhook', ({ adapter, idField, referenceField }) => {
  const body = (fields: Record<string, unknown>) => JSON.stringify(fields);

  it('reads the event id and the reference from its own field names', () => {
    expect(adapter.parseWebhook(body({ [idField]: 'evt-1', [referenceField]: 'fund-1' }))).toEqual({
      eventId: 'evt-1',
      reference: 'fund-1',
    });
  });

  it('ignores every other field', () => {
    const parsed = adapter.parseWebhook(
      body({ [idField]: 'evt-1', [referenceField]: 'fund-1', state: 'SUCCESSFUL', code: '00', amount: 100000 }),
    );

    expect(parsed).toEqual({ eventId: 'evt-1', reference: 'fund-1' });
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['a number', 42],
    ['an object', { nested: true }],
  ])('gives a null reference when the reference is %s', (_name, reference) => {
    const fields: Record<string, unknown> = { [idField]: 'evt-1' };

    if (reference !== undefined) {
      fields[referenceField] = reference;
    }

    expect(adapter.parseWebhook(body(fields))).toEqual({ eventId: 'evt-1', reference: null });
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['an empty body', ''],
    ['a JSON array', '[]'],
    ['a JSON string', '"evt-1"'],
    ['JSON null', 'null'],
    ['an object without an event id', '{"unrelated":true}'],
  ])('throws for %s', (_name, raw) => {
    expect(() => adapter.parseWebhook(raw)).toThrow();
  });

  it.each([
    ['an empty event id', ''],
    ['a numeric event id', 123],
    ['an event id that is too long', 'e'.repeat(256)],
  ])('throws for %s', (_name, eventId) => {
    expect(() => adapter.parseWebhook(body({ [idField]: eventId, [referenceField]: 'fund-1' }))).toThrow(
      `"${idField}"`,
    );
  });
});

describe('the two providers use different shapes', () => {
  it('MockPayA does not understand MockPayB payloads, and the other way round', () => {
    const payloadForA = JSON.stringify({ event_id: 'evt-1', ref: 'fund-1', state: 'SUCCESSFUL' });
    const payloadForB = JSON.stringify({ id: 'evt-1', txnId: 'fund-1', code: '00' });

    expect(() => new MockPayA().parseWebhook(payloadForB)).toThrow();
    expect(() => new MockPayB().parseWebhook(payloadForA)).toThrow();
  });
});