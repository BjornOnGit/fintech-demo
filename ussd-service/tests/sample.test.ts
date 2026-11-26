import express from 'express';
import Redis from 'ioredis';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

describe('toolchain', () => {
  it('serves a request through express and supertest', async () => {
    const app = express();
    app.get('/ping', (_req, res) => {
      res.json({ ok: true });
    });

    const res = await request(app).get('/ping');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('loads ioredis without connecting', () => {
    const redis = new Redis({ lazyConnect: true });

    expect(typeof redis.get).toBe('function');

    redis.disconnect();
  });
});