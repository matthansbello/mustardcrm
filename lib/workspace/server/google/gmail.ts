/**
 * Gmail send (gmail.send scope): build an RFC 2822 / MIME message and send it from the
 * member's own account (notionprd.md §8.3). Pure message building + one REST call.
 */
import { randomBytes } from 'node:crypto';
import { googleJson } from './http';

export const MAX_RECIPIENTS = 25;
const EMAIL = /^[^\s@<>,;"()\\[\]:]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function isValidEmail(v: string): boolean {
  return EMAIL.test(v.trim()) && v.length <= 254;
}

/** Header values must never carry line breaks (header injection). */
export function sanitizeHeader(v: string): string {
  return v.replace(/[\r\n]+/g, ' ').trim();
}

/** RFC 2047 encoded-word for non-ASCII header text. */
export function encodeHeaderText(v: string): string {
  const clean = sanitizeHeader(v);
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function wrapBase64(s: string): string {
  return s.replace(/.{1,76}/g, '$&\r\n').trimEnd();
}

export interface MailInput {
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  html: string;
  replyTo?: string | null;
}

/** MIME multipart/alternative message (text + HTML), both base64 encoded. */
export function buildMimeMessage(input: MailInput, boundary = `ws_${randomBytes(12).toString('hex')}`): string {
  const to = input.to.map((e) => e.trim()).filter(Boolean);
  const cc = (input.cc || []).map((e) => e.trim()).filter(Boolean);
  if (!to.length) throw new Error('Add at least one recipient.');
  if (to.length + cc.length > MAX_RECIPIENTS) throw new Error(`Send to at most ${MAX_RECIPIENTS} people at once.`);
  for (const e of [...to, ...cc]) if (!isValidEmail(e)) throw new Error(`“${sanitizeHeader(e).slice(0, 80)}” isn’t a valid email address.`);
  if (input.replyTo && !isValidEmail(input.replyTo)) throw new Error('Invalid reply-to address.');

  const headers = [
    `To: ${to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    ...(input.replyTo ? [`Reply-To: ${input.replyTo.trim()}`] : []),
    `Subject: ${encodeHeaderText(input.subject || '(no subject)')}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type: string, body: string) =>
    [`--${boundary}`, `Content-Type: ${type}; charset="UTF-8"`, 'Content-Transfer-Encoding: base64', '', wrapBase64(Buffer.from(body, 'utf8').toString('base64'))].join('\r\n');
  return [...headers, '', part('text/plain', input.text), part('text/html', input.html), `--${boundary}--`, ''].join('\r\n');
}

export function toBase64Url(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64url');
}

export function sendGmail(token: string, mime: string): Promise<{ id: string; threadId: string }> {
  return googleJson<{ id: string; threadId: string }>('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    token,
    json: { raw: toBase64Url(mime) },
    timeoutMs: 30_000,
  });
}
