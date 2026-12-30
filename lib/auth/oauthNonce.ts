import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextResponse } from 'next/server';

/**
 * Binds an OAuth flow to the browser that started it. The signed `state` alone proves which
 * user started the flow, but not that the same browser finishes it: an attacker could start
 * a mailbox connection and send the consent link to a victim, ending up with the victim's
 * mailbox on the attacker's account. The start route sets a random nonce in an httpOnly
 * cookie and in the state; the callback requires both to match.
 */
const COOKIE = 'mustard_oauth_nonce';

export function newOAuthNonce(): string {
  return randomBytes(18).toString('base64url');
}

export function setOAuthNonceCookie(response: NextResponse, nonce: string) {
  response.cookies.set(COOKIE, nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    // Lax: sent on the provider's top-level redirect back to the callback.
    sameSite: 'lax',
    path: '/api/auth',
    maxAge: 15 * 60,
  });
}

export function oauthNonceMatches(request: Request, expected: string | undefined): boolean {
  if (!expected) return false;
  const cookie = (request.headers.get('cookie') || '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`));
  const actual = cookie ? decodeURIComponent(cookie.slice(COOKIE.length + 1)) : '';
  if (!actual || actual.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

export function clearOAuthNonceCookie(response: NextResponse) {
  response.cookies.set(COOKIE, '', { httpOnly: true, path: '/api/auth', maxAge: 0 });
}
