/**
 * OAuth `state` for the workspace Google connection, modelled on the CRM's
 * lib/auth/oauthNonce.ts (copied, not shared, so the two flows can't interfere):
 *
 *  - `state` is an HMAC-signed payload (uid, feature, return path, expiry, nonce), so the
 *    callback knows which member started the flow and that nobody altered it;
 *  - the same random nonce is set in an httpOnly cookie scoped to the callback path, and the
 *    callback requires both to match, so only the browser that started the flow can finish
 *    it (an attacker can't send their consent link to a victim and capture the victim's
 *    Google account on their own workspace user, or the reverse);
 *  - the nonce is one-time: the callback clears the cookie.
 * Framework-free (returns Set-Cookie strings instead of using NextResponse).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { GoogleFeature } from '../../shared/types';
import type { Env } from './env';

export const NONCE_COOKIE = 'ws_google_oauth_nonce';
const COOKIE_PATH = '/api/ws/integrations/google';
const STATE_TTL_MS = 15 * 60 * 1000;

export interface OAuthStatePayload {
  uid: string;
  workspaceId: string;
  feature: GoogleFeature;
  /** Relative path to return to after the callback. */
  returnTo: string;
  nonce: string;
  /** Expiry (epoch ms). */
  exp: number;
}

/**
 * HMAC key for `state`. WS_OAUTH_STATE_SECRET when set, else derived from an existing server
 * secret (TOKEN_ENCRYPTION_KEY, required in production by the CRM, or WS_TOKEN_ENC_KEY).
 * The derivation label keeps it distinct from those keys' own use.
 */
export function stateKey(env: Env = process.env): Buffer {
  const base = (env.WS_OAUTH_STATE_SECRET || env.TOKEN_ENCRYPTION_KEY || env.WS_TOKEN_ENC_KEY || '').trim();
  if (base.length < 16) {
    throw new Error('Google connections need a server secret for OAuth state: set WS_OAUTH_STATE_SECRET (32+ random characters).');
  }
  return createHmac('sha256', base).update('mustard-workspace/google-oauth-state/v1').digest();
}

export function newNonce(): string {
  return randomBytes(18).toString('base64url');
}

export function signState(payload: OAuthStatePayload, key: Buffer): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyState(state: string | null | undefined, key: Buffer, now = Date.now()): OAuthStatePayload | null {
  if (!state || state.length > 4096) return null;
  const [body, sig, extra] = state.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const expected = createHmac('sha256', key).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as OAuthStatePayload;
    if (typeof payload.exp !== 'number' || payload.exp < now) return null;
    if (!payload.uid || !payload.nonce || !payload.feature) return null;
    return payload;
  } catch {
    return null;
  }
}

export function stateExpiry(now = Date.now()): number {
  return now + STATE_TTL_MS;
}

/** Only same-site relative paths are allowed as return targets. */
export function safeReturnPath(raw: string | null | undefined, fallback: string): string {
  const v = (raw || '').trim();
  if (!v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\') || /[\r\n]/.test(v)) return fallback;
  return v.slice(0, 500);
}

export function nonceCookie(nonce: string, secure: boolean): string {
  return `${NONCE_COOKIE}=${encodeURIComponent(nonce)}; Path=${COOKIE_PATH}; Max-Age=${STATE_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function clearNonceCookie(secure: boolean): string {
  return `${NONCE_COOKIE}=; Path=${COOKIE_PATH}; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function readCookie(cookieHeader: string | null | undefined, name: string): string {
  const found = (cookieHeader || '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`));
  if (!found) return '';
  try {
    return decodeURIComponent(found.slice(name.length + 1));
  } catch {
    return '';
  }
}

/** Constant-time comparison of the cookie nonce with the one in `state`. */
export function nonceMatches(cookieHeader: string | null | undefined, expected: string | undefined): boolean {
  if (!expected) return false;
  const actual = readCookie(cookieHeader, NONCE_COOKIE);
  if (!actual || actual.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}
