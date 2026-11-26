import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { parseUssdRequest } from '../src/routes/ussd';

const valid = {
  sessionId: 'ATUid_0f9a8b7c6d5e',
  serviceCode: '*384*123#',
  phoneNumber: '+2348031234567',
  text: '1*2*5000',
};

describe('parseUssdRequest', () => {
  it('returns the four fields of a valid request', () => {
    expect(parseUssdRequest(valid)).toEqual(valid);
  });

  it('accepts an empty text, which is what the first request of a session sends', () => {
    expect(parseUssdRequest({ ...valid, text: '' })).toEqual({ ...valid, text: '' });
  });

  it.each(['sessionId', 'serviceCode', 'phoneNumber', 'text'])('returns null when %s is missing', (name) => {
    const body: Record<string, unknown> = { ...valid };
    delete body[name];

    expect(parseUssdRequest(body)).toBeNull();
  });

  it.each([
    ['sessionId', ''],
    ['sessionId', '   '],
    ['serviceCode', ''],
    ['serviceCode', '   '],
    ['phoneNumber', ''],
    ['phoneNumber', '   '],
  ])('returns null when %s is blank ("%s")', (name, value) => {
    expect(parseUssdRequest({ ...valid, [name]: value })).toBeNull();
  });

  it.each(['sessionId', 'serviceCode', 'phoneNumber', 'text'])(
    'returns null when %s is sent more than once',
    (name) => {
      expect(parseUssdRequest({ ...valid, [name]: ['a', 'b'] })).toBeNull();
    },
  );

  it('returns null when a field is not a string', () => {
    expect(parseUssdRequest({ ...valid, phoneNumber: 2348031234567 })).toBeNull();
    expect(parseUssdRequest({ ...valid, text: null })).toBeNull();
    expect(parseUssdRequest({ ...valid, sessionId: { id: 'a' } })).toBeNull();
  });

  it.each([undefined, null, 'sessionId=a', 123, true])('returns null when the body is %s', (body) => {
    expect(parseUssdRequest(body)).toBeNull();
  });

  it('trims the identifiers but leaves the text exactly as received', () => {
    const parsed = parseUssdRequest({
      sessionId: ' ATUid_1 ',
      serviceCode: ' *384*123# ',
      phoneNumber: ' 2348031234567 ',
      text: ' 1*2 ',
    });

    expect(parsed).toEqual({
      sessionId: 'ATUid_1',
      serviceCode: '*384*123#',
      phoneNumber: '2348031234567',
      text: ' 1*2 ',
    });
  });

  it.each([
    ['contains a space', 'abc def'],
    ['contains a newline', 'abc\ndef'],
    ['is not ASCII', 'séssion-1'],
    ['is 201 characters long', 'x'.repeat(201)],
  ])('returns null when the sessionId %s', (_name, sessionId) => {
    expect(parseUssdRequest({ ...valid, sessionId })).toBeNull();
  });

  it('accepts a sessionId of exactly 200 characters', () => {
    const sessionId = 'x'.repeat(200);

    expect(parseUssdRequest({ ...valid, sessionId })?.sessionId).toBe(sessionId);
  });
});

describe('POST /ussd', () => {
  const post = (body: Record<string, string>) => request(createApp()).post('/ussd').type('form').send(body);

  it('accepts a valid form body and answers in the USSD format', async () => {
    const res = await post(valid);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toMatch(/^(CON|END) /);
    expect(res.text).not.toBe('END Invalid request');
  });

  it('accepts an empty text (the first request of a session)', async () => {
    const res = await post({ ...valid, text: '' });

    expect(res.status).toBe(200);
    expect(res.text).not.toBe('END Invalid request');
  });

  it.each(['sessionId', 'serviceCode', 'phoneNumber', 'text'])(
    'answers "END Invalid request" when %s is missing',
    async (name) => {
      const body: Record<string, string> = { ...valid };
      delete body[name];

      const res = await post(body);

      // Telcos expect a normal 200 with a CON/END body, even for a bad request.
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/plain/);
      expect(res.text).toBe('END Invalid request');
    },
  );

  it.each([
    ['an empty body', ''],
    ['a duplicated field', 'sessionId=a&sessionId=b&serviceCode=*1%23&phoneNumber=0803&text='],
    ['a blank sessionId', 'sessionId=&serviceCode=*1%23&phoneNumber=0803&text='],
  ])('answers "END Invalid request" for %s', async (_name, raw) => {
    const res = await request(createApp())
      .post('/ussd')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.text).toBe('END Invalid request');
  });

  it('answers "END Invalid request" for a JSON body, because telcos send form fields', async () => {
    const res = await request(createApp()).post('/ussd').send(valid);

    expect(res.status).toBe(200);
    expect(res.text).toBe('END Invalid request');
  });

  it('answers "END Invalid request" for a body that is far too large', async () => {
    const res = await post({ ...valid, text: 'x'.repeat(10_000) });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe('END Invalid request');
  });

  it('only answers POST', async () => {
    const res = await request(createApp()).get('/ussd');

    expect(res.status).toBe(404);
  });
});