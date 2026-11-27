import express from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

describe('gateway-service toolchain', () => {
  it('loads express, pg and supertest', async () => {
    const app = express();
    app.get('/ping', (_req, res) => {
      res.send('pong');
    });

    const response = await request(app).get('/ping');

    expect(response.status).toBe(200);
    expect(response.text).toBe('pong');
    expect(typeof Pool).toBe('function');
  });
});