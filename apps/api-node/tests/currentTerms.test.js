import request from 'supertest';
import app from '../src/app.js';
import { acceptedTerms } from '../src/domain/terms.js';

it('exposa els termes públics i identifica una configuració absent', async () => {
  const saved = { ...process.env };
  try {
    process.env.TERMS_VERSION = 'v1';
    process.env.TERMS_URL = 'https://example.org/terms/v1';
    const ok = await request(app).get('/auth/terms');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ version: 'v1', url: process.env.TERMS_URL });
    delete process.env.TERMS_VERSION;
    const missing = await request(app).get('/auth/terms');
    expect(missing.status).toBe(503);
    expect(missing.body.code).toBe('TERMS_NOT_CONFIGURED');
    expect(() => acceptedTerms('v1')).toThrow('Versió de termes sense configurar');
  } finally { process.env = saved; }
});
