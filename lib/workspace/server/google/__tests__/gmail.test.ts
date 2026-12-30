import { describe, expect, it } from 'vitest';
import { buildMimeMessage, encodeHeaderText, isValidEmail, toBase64Url } from '../gmail';

describe('buildMimeMessage', () => {
  const msg = buildMimeMessage({ to: ['a@x.com', ' b@y.org '], cc: ['c@z.io'], subject: 'Hi', text: 'Plain ✓', html: '<p>Rich ✓</p>' }, 'BOUNDARY');

  it('has RFC 2822 headers and a multipart/alternative body', () => {
    const [head, body] = msg.split('\r\n\r\n');
    expect(head.split('\r\n')).toEqual(['To: a@x.com, b@y.org', 'Cc: c@z.io', 'Subject: Hi', 'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="BOUNDARY"']);
    expect(body).toBe('--BOUNDARY\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64');
    expect(msg).toContain(Buffer.from('Plain ✓').toString('base64'));
    expect(msg).toContain(Buffer.from('<p>Rich ✓</p>').toString('base64'));
    expect(msg.trimEnd().endsWith('--BOUNDARY--')).toBe(true);
  });

  it('encodes non-ASCII subjects and blocks header injection', () => {
    expect(encodeHeaderText('Café notes')).toBe(`=?UTF-8?B?${Buffer.from('Café notes').toString('base64')}?=`);
    const injected = buildMimeMessage({ to: ['a@x.com'], subject: 'Hi\r\nBcc: evil@x.com', text: '', html: '' }, 'B');
    expect(injected).not.toMatch(/\r\nBcc:/);
    expect(injected).toContain('Subject: Hi Bcc: evil@x.com');
  });

  it('validates recipients', () => {
    expect(() => buildMimeMessage({ to: [], subject: '', text: '', html: '' })).toThrow(/recipient/);
    expect(() => buildMimeMessage({ to: ['a@x.com\r\nBcc: e@x.com'], subject: '', text: '', html: '' })).toThrow(/valid email/);
    expect(() => buildMimeMessage({ to: Array.from({ length: 26 }, (_, i) => `u${i}@x.com`), subject: '', text: '', html: '' })).toThrow(/at most/);
    expect(isValidEmail('first.last+tag@sub.example.co')).toBe(true);
    expect(isValidEmail('nope')).toBe(false);
  });

  it('wraps long base64 lines and encodes the raw message base64url', () => {
    const long = buildMimeMessage({ to: ['a@x.com'], subject: 's', text: 'x'.repeat(500), html: '' }, 'B');
    expect(long.split('\r\n').every((l) => l.length <= 998)).toBe(true);
    expect(toBase64Url('??>>')).not.toMatch(/[+/=]/);
  });
});
