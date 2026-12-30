/**
 * Access tokens on demand. The refresh token is decrypted only in server memory, exchanged
 * for an access token, and the access token is cached in memory until shortly before it
 * expires (never stored). Framework-free.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { GoogleFeature } from '../../shared/types';
import { decryptSecret, type CryptoDeps } from './crypto';
import { googleOAuthConfig } from './env';
import { GoogleApiError } from './http';
import { refreshAccessToken } from './oauth';
import { FEATURE_LABEL, hasFeatureScopes } from './scopes';
import { loadIntegration, loadSecret, secretAad, setIntegrationError } from './store';

export type GoogleConnectionCode = 'google_not_connected' | 'google_scope_missing' | 'google_reconnect' | 'google_not_configured';

/** The member's Google account can't be used for `feature` (not connected, scope missing, revoked). */
export class GoogleNotConnectedError extends Error {
  constructor(
    public code: GoogleConnectionCode,
    message: string,
    public feature: GoogleFeature | null
  ) {
    super(message);
    this.name = 'GoogleNotConnectedError';
  }
}

interface Cached {
  token: string;
  expiresAt: number;
}
const cache = new Map<string, Cached>();
const MARGIN_MS = 90_000;

export function clearTokenCache(uid: string) {
  for (const key of [...cache.keys()]) if (key.startsWith(`${uid}|`)) cache.delete(key);
}

export interface TokenOptions {
  /** Ask Google for a token limited to these scopes (e.g. drive.file for the Picker). */
  downscope?: string[];
  crypto?: CryptoDeps;
}

/**
 * Access token for `uid`, checking that `feature` is connected and turned on.
 * Throws GoogleNotConnectedError with a message that says what to do.
 */
export async function getAccessToken(db: Firestore, uid: string, feature: GoogleFeature | null, opts: TokenOptions = {}): Promise<string> {
  const label = feature ? FEATURE_LABEL[feature] : 'Google';
  const config = googleOAuthConfig();
  if (!config) throw new GoogleNotConnectedError('google_not_configured', 'Google integrations aren’t configured on this server.', feature);

  const integration = await loadIntegration(db, uid);
  if (!integration || integration.status === 'revoked') {
    throw new GoogleNotConnectedError('google_not_connected', `Connect ${label} in Settings → Integrations first.`, feature);
  }
  if (integration.status === 'error' && /reconnect/i.test(integration.lastError || '')) {
    throw new GoogleNotConnectedError('google_reconnect', `Your Google connection stopped working. Reconnect ${label} in Settings → Integrations.`, feature);
  }
  if (feature && (!hasFeatureScopes(integration.scopes, feature) || !integration.features.includes(feature))) {
    throw new GoogleNotConnectedError('google_scope_missing', `Turn on ${label} in Settings → Integrations first.`, feature);
  }

  const key = `${uid}|${(opts.downscope || []).join(' ')}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt - MARGIN_MS > Date.now()) return hit.token;

  const secret = await loadSecret(db, uid);
  if (!secret) throw new GoogleNotConnectedError('google_not_connected', `Connect ${label} in Settings → Integrations first.`, feature);
  const refreshToken = await decryptSecret(secret.refreshToken, secretAad(uid), opts.crypto);
  try {
    const res = await refreshAccessToken(config, refreshToken, opts.downscope);
    cache.set(key, { token: res.access_token, expiresAt: Date.now() + (res.expires_in || 3600) * 1000 });
    return res.access_token;
  } catch (err) {
    if (err instanceof GoogleApiError && (err.reason === 'invalid_grant' || err.reason === 'unauthorized_client')) {
      clearTokenCache(uid);
      await setIntegrationError(db, uid, 'Google access was revoked or expired. Reconnect Google.');
      throw new GoogleNotConnectedError('google_reconnect', `Your Google connection stopped working. Reconnect ${label} in Settings → Integrations.`, feature);
    }
    throw err;
  }
}
