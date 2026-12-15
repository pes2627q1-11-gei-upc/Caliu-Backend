import { OAuth2Client } from 'google-auth-library';

function gmailConfigured() {
  const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN } = process.env;
  return Boolean(GMAIL_CLIENT_ID && GMAIL_CLIENT_SECRET && GMAIL_REFRESH_TOKEN);
}

export function resetEmailConfigured() {
  return Boolean(process.env.RESET_EMAIL_FROM && (gmailConfigured() || process.env.RESEND_API_KEY));
}

async function sendGmail(email, text) {
  const client = new OAuth2Client(process.env.GMAIL_CLIENT_ID, process.env.GMAIL_CLIENT_SECRET);
  client.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  const subject = Buffer.from('Caliu · Recuperació de contrasenya').toString('base64');
  const message = [
    `From: ${process.env.RESET_EMAIL_FROM}`,
    `To: ${email}`,
    `Subject: =?UTF-8?B?${subject}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text).toString('base64').match(/.{1,76}/g).join('\r\n'),
  ].join('\r\n');
  await client.request({
    url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    method: 'POST',
    timeout: 8000,
    data: { raw: Buffer.from(message).toString('base64url') },
  });
}

export async function sendResetCode(email, token) {
  const text = `Introdueix aquest codi a Caliu per canviar la contrasenya: ${token}\nCaduca en 30 minuts. Si no l’has demanat, ignora aquest missatge.`;
  if (gmailConfigured()) return sendGmail(email, text);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: process.env.RESET_EMAIL_FROM, to: [email], subject: 'Caliu · Recuperació de contrasenya',
      text,
    }),
  });
  if (!response.ok) throw new Error('Error del servei de correu');
}
