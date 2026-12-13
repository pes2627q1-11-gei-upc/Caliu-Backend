import { jest } from '@jest/globals';
import { OAuth2Client } from 'google-auth-library';
import { resetEmailConfigured, sendResetCode } from '../src/services/resetEmail.js';

beforeEach(() => {
  jest.replaceProperty(process, 'env', {
    GMAIL_CLIENT_ID: 'client', GMAIL_CLIENT_SECRET: 'secret',
    GMAIL_REFRESH_TOKEN: 'refresh', RESET_EMAIL_FROM: 'sender@example.org',
  });
});
afterEach(() => jest.restoreAllMocks());

it('envia el codi per Gmail amb el destinatari i el text correctes', async () => {
  const send = jest.spyOn(OAuth2Client.prototype, 'request').mockResolvedValue({});
  expect(resetEmailConfigured()).toBe(true);
  await sendResetCode('user@example.org', '123456');
  const options = send.mock.calls[0][0];
  expect(options.url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
  const [headers, body] = Buffer.from(options.data.raw, 'base64url').toString().split('\r\n\r\n');
  expect(headers).toContain('To: user@example.org');
  expect(headers).toContain('From: sender@example.org');
  expect(Buffer.from(body, 'base64').toString()).toContain('123456');
});

it('desactiva la recuperació amb configuració incompleta', () => {
  delete process.env.GMAIL_REFRESH_TOKEN;
  expect(resetEmailConfigured()).toBe(false);
});

it('propaga els errors de Gmail sense reenviar el codi per Resend', async () => {
  process.env.RESEND_API_KEY = 'test';
  jest.spyOn(OAuth2Client.prototype, 'request').mockRejectedValue(new Error('Gmail'));
  await expect(sendResetCode('user@example.org', '123456')).rejects.toThrow('Gmail');
});
