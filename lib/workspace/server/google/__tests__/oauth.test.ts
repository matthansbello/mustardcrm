import { describe, expect, it } from 'vitest';
import { buildAuthUrl } from '../oauth';
import { clearNonceCookie, newNonce, nonceCookie, nonceMatches, safeReturnPath, signState, stateKey, verifyState } from '../oauthState';
import { featuresGranted, hasFeatureScopes, parseScopes, scopesForFeature } from '../scopes';
import { calendarWebhookUrl, pickerConfig, wsRedirectUri } from '../env';

const key = stateKey({ WS_OAUTH_STATE_SECRET: 'x'.repeat(40) });
const payload = { uid: 'u1', workspaceId: 'org', feature: 'calendar' as const, returnTo: '/w/org/settings/integrations', nonce: 'n1', exp: Date.now() + 60_000 };

describe('OAuth state', () => {
  it('round-trips a signed payload', () => {
    expect(verifyState(signState(payload, key), key)).toEqual(payload);
  });

  it('rejects tampering, other keys, expiry and junk', () => {
    const s = signState(payload, key);
    const [body, sig] = s.split('.');
    const forged = Buffer.from(JSON.stringify({ ...payload, uid: 'attacker' })).toString('base64url');
    expect(verifyState(`${forged}.${sig}`, key)).toBeNull();
    expect(verifyState(`${body}.${sig}x`, key)).toBeNull();
    expect(verifyState(s, stateKey({ WS_OAUTH_STATE_SECRET: 'y'.repeat(40) }))).toBeNull();
    expect(verifyState(signState({ ...payload, exp: Date.now() - 1 }, key), key)).toBeNull();
    expect(verifyState('nonsense', key)).toBeNull();
    expect(verifyState(null, key)).toBeNull();
  });

  it('needs a server secret', () => {
    expect(() => stateKey({})).toThrow(/WS_OAUTH_STATE_SECRET/);
    expect(() => stateKey({ TOKEN_ENCRYPTION_KEY: 'z'.repeat(32) })).not.toThrow();
  });

  it('binds the flow to the browser through an httpOnly nonce cookie', () => {
    const nonce = newNonce();
    const cookie = nonceCookie(nonce, true);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/Path=\/api\/ws\/integrations\/google/);
    const header = `other=1; ${cookie.split(';')[0]}`;
    expect(nonceMatches(header, nonce)).toBe(true);
    expect(nonceMatches(header, `${nonce.slice(0, -1)}X`)).toBe(false);
    expect(nonceMatches('', nonce)).toBe(false);
    expect(nonceMatches(header, undefined)).toBe(false);
    expect(clearNonceCookie(false)).toMatch(/Max-Age=0/);
  });

  it('only returns to same-site paths', () => {
    expect(safeReturnPath('/w/org/p/1', '/x')).toBe('/w/org/p/1');
    expect(safeReturnPath('//evil.com', '/x')).toBe('/x');
    expect(safeReturnPath('https://evil.com', '/x')).toBe('/x');
    expect(safeReturnPath('/\\evil.com', '/x')).toBe('/x');
    expect(safeReturnPath('/ok\r\nSet-Cookie: a', '/x')).toBe('/x');
  });
});

describe('incremental authorisation URL', () => {
  it('asks only for the feature scopes, offline, with granted scopes included', () => {
    const url = new URL(buildAuthUrl({ clientId: 'cid', redirectUri: 'https://app/cb', scopes: scopesForFeature('gmail'), state: 's', forceConsent: false, loginHint: 'a@b.co' }));
    expect(url.searchParams.get('scope')).toBe('openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('include_granted_scopes')).toBe('true');
    expect(url.searchParams.get('prompt')).toBeNull();
    expect(url.searchParams.get('login_hint')).toBe('a@b.co');
    expect(url.searchParams.get('response_type')).toBe('code');
  });

  it('forces consent only when no refresh token is held', () => {
    const url = new URL(buildAuthUrl({ clientId: 'c', redirectUri: 'r', scopes: ['openid'], state: 's', forceConsent: true }));
    expect(url.searchParams.get('prompt')).toBe('consent');
  });
});

describe('scopes', () => {
  it('normalises Google’s short names and works out granted features', () => {
    const granted = parseScopes('email openid https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.file');
    expect(granted).toContain('https://www.googleapis.com/auth/userinfo.email');
    expect(featuresGranted(granted)).toEqual(['calendar', 'drive']);
    expect(hasFeatureScopes(granted, 'sheets')).toBe(false);
  });
});

describe('env helpers', () => {
  it('uses the configured redirect only on the same origin', () => {
    expect(wsRedirectUri('https://a.example', { WS_GOOGLE_REDIRECT_URI: 'https://a.example/api/ws/integrations/google/callback/' })).toBe('https://a.example/api/ws/integrations/google/callback');
    expect(wsRedirectUri('https://b.example', { WS_GOOGLE_REDIRECT_URI: 'https://a.example/api/ws/integrations/google/callback' })).toBe('https://b.example/api/ws/integrations/google/callback');
  });
  it('needs public HTTPS for Calendar push', () => {
    expect(calendarWebhookUrl({ APP_URL: 'http://localhost:3000' })).toBeNull();
    expect(calendarWebhookUrl({ APP_URL: 'https://app.example' })).toBe('https://app.example/api/ws/integrations/google/calendar/notify');
    expect(calendarWebhookUrl({ WS_CALENDAR_WEBHOOK_URL: 'https://fn.example/wsCalendarNotify' })).toBe('https://fn.example/wsCalendarNotify');
  });
  it('derives the Picker app id from the client id', () => {
    expect(pickerConfig({ NEXT_PUBLIC_GOOGLE_PICKER_API_KEY: 'k', GOOGLE_CLIENT_ID: '1234567-abc.apps.googleusercontent.com' })).toEqual({ apiKey: 'k', appId: '1234567', clientId: '1234567-abc.apps.googleusercontent.com' });
    expect(pickerConfig({ GOOGLE_CLIENT_ID: 'x' })).toBeNull();
  });
});
