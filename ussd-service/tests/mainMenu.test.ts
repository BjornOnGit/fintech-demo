import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { mainMenu } from '../src/menu/mainMenu';

describe('mainMenu', () => {
  it('shows the menu when the text is empty', () => {
    expect(mainMenu('')).toBe('CON 1. Balance\n2. Transfer\n3. Buy units');
  });

  it('keeps the CON prefix, because the session continues', () => {
    expect(mainMenu('')).toMatch(/^CON /);
  });

  it.each(['1', '2', '3', '2*08031234567', '1*', '*', ' ', 'anything'])(
    'has nothing to show once the customer has entered "%s"',
    (text) => {
      expect(mainMenu(text)).toBeNull();
    },
  );
});

describe('POST /ussd with an empty text', () => {
  const valid = {
    sessionId: 'ATUid_0f9a8b7c6d5e',
    serviceCode: '*384*123#',
    phoneNumber: '+2348031234567',
  };

  it('answers with the main menu', async () => {
    const res = await request(createApp())
      .post('/ussd')
      .type('form')
      .send({ ...valid, text: '' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe('CON 1. Balance\n2. Transfer\n3. Buy units');
  });

  it('does not show the main menu once the customer has entered something', async () => {
    const res = await request(createApp())
      .post('/ussd')
      .type('form')
      .send({ ...valid, text: '9' });

    expect(res.status).toBe(200);
    expect(res.text).not.toContain('1. Balance');
  });
});