import request from 'supertest';
import app from '../src/app.js';

describe('GET /health', () => {
  it('respon 200 i status ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
