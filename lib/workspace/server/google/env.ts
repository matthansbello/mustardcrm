/**
 * Environment for the Google integrations. Read at call time (not import time) so tests and
 * Cloud Functions secrets work. Framework-free.
 *
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET   same OAuth client as the CRM's Gmail connection
 *   WS_GOOGLE_REDIRECT_URI                    optional; default {origin}/api/ws/integrations/google/callback
 *   WS_KMS_KEY_NAME                           Cloud KMS key for refresh tokens (preferred)
 *   WS_TOKEN_ENC_KEY                          base64 32-byte AES-256-GCM key (used only without KMS)
 *   WS_OAUTH_STATE_SECRET                     optional HMAC key for OAuth `state` (falls back, see oauthState.ts)
 *   WS_CALENDAR_WEBHOOK_URL                   optional; public HTTPS address for Calendar push notifications
 *   NEXT_PUBLIC_GOOGLE_PICKER_API_KEY         browser API key restricted to the Picker API + app domain
 *   GOOGLE_PICKER_APP_ID                      optional; Cloud project number (default: from the client id)
 */

export type Env = Record<string, string | undefined>;

const clean = (v?: string) => (v || '').trim().replace(/^["']|["']$/g, '');

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
}

export function googleOAuthConfig(env: Env = process.env): GoogleOAuthConfig | null {
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  const clientSecret = clean(env.GOOGLE_CLIENT_SECRET);
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export const CALLBACK_PATH = '/api/ws/integrations/google/callback';
export const NOTIFY_PATH = '/api/ws/integrations/google/calendar/notify';

/** Absolute app URL for links back to pages (emails, event descriptions, Sheets). */
export function appBaseUrl(env: Env = process.env): string {
  return (clean(env.APP_URL) || clean(env.NEXT_PUBLIC_APP_URL) || 'http://localhost:3000').replace(/\/+$/, '');
}

/**
 * OAuth redirect URI: WS_GOOGLE_REDIRECT_URI when it is on the same origin as the request,
 * else the callback on the request's own origin (it must be registered on the OAuth client).
 */
export function wsRedirectUri(requestOrigin: string, env: Env = process.env): string {
  const configured = clean(env.WS_GOOGLE_REDIRECT_URI);
  if (configured) {
    try {
      const u = new URL(configured);
      if (u.origin === requestOrigin) return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    } catch {
      // ignore a malformed value
    }
  }
  return `${requestOrigin}${CALLBACK_PATH}`;
}

/** Where Google Calendar should POST push notifications; null when no public HTTPS address. */
export function calendarWebhookUrl(env: Env = process.env): string | null {
  const configured = clean(env.WS_CALENDAR_WEBHOOK_URL);
  const candidate = configured || `${appBaseUrl(env)}${NOTIFY_PATH}`;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:' || u.hostname === 'localhost') return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function pickerConfig(env: Env = process.env): { apiKey: string; appId: string; clientId: string } | null {
  const apiKey = clean(env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY);
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  if (!apiKey || !clientId) return null;
  // OAuth client ids start with the Cloud project number ("123456789-abc.apps.googleusercontent.com").
  const appId = clean(env.GOOGLE_PICKER_APP_ID) || clientId.split('-')[0] || '';
  return { apiKey, appId, clientId };
}
