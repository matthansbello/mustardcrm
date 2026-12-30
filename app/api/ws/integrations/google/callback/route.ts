import { NextResponse } from 'next/server';
import { getAppUrl } from '@/lib/appUrl';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { GoogleFeature, WorkspaceMember } from '@/lib/workspace/shared/types';
import { loadAdmin, memberDocId } from '@/lib/workspace/server/context';
import { decryptSecret, encryptSecret } from '@/lib/workspace/server/google/crypto';
import { googleOAuthConfig, wsRedirectUri } from '@/lib/workspace/server/google/env';
import { exchangeCode, fetchUserInfo, revokeToken } from '@/lib/workspace/server/google/oauth';
import { clearNonceCookie, nonceMatches, verifyState, stateKey, type OAuthStatePayload } from '@/lib/workspace/server/google/oauthState';
import { featuresGranted, hasFeatureScopes, parseScopes } from '@/lib/workspace/server/google/scopes';
import { loadIntegration, loadSecret, saveConnection, secretAad } from '@/lib/workspace/server/google/store';
import { clearTokenCache } from '@/lib/workspace/server/google/tokens';

/**
 * GET /api/ws/integrations/google/callback?code=…&state=…  (Google redirects here)
 * Server-side code exchange. Checks the signed state, the one-time nonce cookie (same
 * browser), that the member is still active, and which scopes were actually granted; then
 * stores the refresh token encrypted in ws_secrets_oauth and the status in ws_integrations.
 * Register {origin}/api/ws/integrations/google/callback on the OAuth client.
 */
export async function GET(request: Request) {
  const appUrl = getAppUrl(request);
  const params = new URL(request.url).searchParams;
  const secure = appUrl.startsWith('https://');

  let state: OAuthStatePayload | null = null;
  try {
    state = verifyState(params.get('state'), stateKey());
  } catch {
    state = null;
  }
  const fallback = state ? state.returnTo : '/w';
  const done = (query: Record<string, string>) => {
    const target = new URL(`${appUrl}${fallback}`);
    for (const [k, v] of Object.entries(query)) target.searchParams.set(k, v);
    const res = NextResponse.redirect(target.toString());
    // One-time: the nonce is cleared whatever the outcome.
    res.headers.append('Set-Cookie', clearNonceCookie(secure));
    return res;
  };

  if (!state) return done({ google: 'error', reason: 'invalid_state' });
  if (!nonceMatches(request.headers.get('cookie'), state.nonce)) return done({ google: 'error', reason: 'session_mismatch' });
  const error = params.get('error');
  if (error) return done({ google: 'error', reason: error === 'access_denied' ? 'access_denied' : 'google_error', feature: state.feature });
  const code = params.get('code');
  if (!code) return done({ google: 'error', reason: 'missing_code' });
  const config = googleOAuthConfig();
  if (!config) return done({ google: 'error', reason: 'not_configured' });

  try {
    const { adminDb: db } = await loadAdmin();
    const memberSnap = await db.collection(COLLECTIONS.members).doc(memberDocId(state.workspaceId, state.uid)).get();
    const member = memberSnap.exists ? (memberSnap.data() as WorkspaceMember) : null;
    if (!member || member.status !== 'active' || member.role === 'guest') return done({ google: 'error', reason: 'not_member' });

    const tokens = await exchangeCode(config, code, wsRedirectUri(appUrl));
    const info = await fetchUserInfo(tokens.access_token);
    if (!info.sub || !info.email) return done({ google: 'error', reason: 'no_identity' });
    const granted = parseScopes(tokens.scope);

    const [previous, previousSecret] = await Promise.all([loadIntegration(db, state.uid), loadSecret(db, state.uid)]);
    const sameAccount = previousSecret?.googleSub === info.sub;
    let refreshToken = tokens.refresh_token ? await encryptSecret(tokens.refresh_token, secretAad(state.uid)) : null;
    if (!refreshToken && sameAccount && previousSecret) refreshToken = previousSecret.refreshToken;
    if (!refreshToken) {
      // Google only issues a refresh token on the consent screen; ask again with prompt=consent.
      return done({ google: 'error', reason: 'no_refresh_token', feature: state.feature });
    }
    if (previousSecret && !sameAccount) {
      // A different Google account replaces the old one: revoke the old grant (best effort).
      await decryptSecret(previousSecret.refreshToken, secretAad(state.uid))
        .then((old) => revokeToken(old))
        .catch(() => undefined);
    }

    // Features the member had turned on stay on if still granted; the requested one is added.
    const grantedFeatures = featuresGranted(granted);
    const keep = sameAccount ? (previous?.features || []).filter((f) => grantedFeatures.includes(f)) : [];
    const requestedGranted = hasFeatureScopes(granted, state.feature);
    const features: GoogleFeature[] = [...new Set<GoogleFeature>([...keep, ...(requestedGranted ? [state.feature] : [])])];

    await saveConnection(db, {
      uid: state.uid,
      workspaceId: state.workspaceId,
      email: info.email.toLowerCase(),
      googleSub: info.sub,
      scopes: granted,
      features,
      refreshToken,
      previous,
      previousSecret,
    });
    clearTokenCache(state.uid);
    // The short-lived access token from the exchange isn't kept anywhere.
    return done(requestedGranted ? { google: 'connected', feature: state.feature } : { google: 'error', reason: 'scope_denied', feature: state.feature });
  } catch (err) {
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'google.callback', message: err instanceof Error ? err.message : String(err) }));
    const reason = (err as { code?: string })?.code === 'encryption_not_configured' ? 'encryption_not_configured' : 'exchange_failed';
    return done({ google: 'error', reason, feature: state.feature });
  }
}
