import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';

describe('GET /health', () => {
  it('returns 200 and {"status":"ok"}', async () => {
    const res = await request(createApp()).get('/health');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('only answers GET', async () => {
    const res = await request(createApp()).post('/health');

    expect(res.status).toBe(404);
  });

  it('returns 404 for an unknown route', async () => {
    const res = await request(createApp()).get('/nope');

    expect(res.status).toBe(404);
  });
});