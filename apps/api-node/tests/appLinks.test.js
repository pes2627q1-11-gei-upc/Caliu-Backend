import request from 'supertest';
import app from '../src/app.js';

const endpoint = '/.well-known/assetlinks.json';
const original = process.env.ANDROID_CERT_SHA256;
afterEach(() => {
  if (original === undefined) delete process.env.ANDROID_CERT_SHA256;
  else process.env.ANDROID_CERT_SHA256 = original;
});

it.each(['', 'AA:BB', 'zz:'.repeat(31) + 'zz'])('rejects invalid fingerprint %s', async (value) => {
  process.env.ANDROID_CERT_SHA256 = value;
  await request(app).get(endpoint).expect(404, []);
});

it('associates the domain with the signed APK', async () => {
  const fingerprint = Array(32).fill('ab').join(':');
  process.env.ANDROID_CERT_SHA256 = fingerprint;
  await request(app).get(endpoint).expect('Content-Type', /json/).expect(200, [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'com.example.caliu',
      sha256_cert_fingerprints: [fingerprint.toUpperCase()],
    },
  }]);
});
