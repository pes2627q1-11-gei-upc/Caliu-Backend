import { jest } from '@jest/globals';
import request from 'supertest';
import app from '../src/app.js';

const originalPythonUrl = process.env.PYTHON_SERVICE_URL;

afterEach(() => {
  jest.restoreAllMocks();
  if (originalPythonUrl === undefined) delete process.env.PYTHON_SERVICE_URL;
  else process.env.PYTHON_SERVICE_URL = originalPythonUrl;
});

describe('GET /health', () => {
  it('respon 200 i status ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('GET /health/chatbot', () => {
  beforeEach(() => {
    process.env.PYTHON_SERVICE_URL = 'http://python-service:8000';
  });

  it('respon 200 si Python respon ok, sense exposar-ne la URL', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'ok', service: 'python-service' }),
    });

    const res = await request(app).get('/health/chatbot');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'python-service' });
    expect(JSON.stringify(res.body)).not.toContain('python-service:8000');
    expect(fetchMock).toHaveBeenCalledWith('http://python-service:8000/health', expect.objectContaining({ method: 'GET' }));
  });

  it('respon 503 si Python retorna un error', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 500, text: async () => '' });

    const res = await request(app).get('/health/chatbot');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable', service: 'python-service', code: 'CHATBOT_UNAVAILABLE' });
  });

  it('respon 503 si Python no és accessible', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new TypeError('fetch failed'));

    const res = await request(app).get('/health/chatbot');

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('CHATBOT_UNAVAILABLE');
  });

  it('respon 503 si falta PYTHON_SERVICE_URL', async () => {
    delete process.env.PYTHON_SERVICE_URL;
    const fetchMock = jest.spyOn(global, 'fetch');

    const res = await request(app).get('/health/chatbot');

    expect(res.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
