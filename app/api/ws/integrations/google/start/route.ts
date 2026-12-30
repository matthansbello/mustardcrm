import { NextResponse } from 'next/server';
import { getAppUrl } from '@/lib/appUrl';
import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';
import { encryptionMode } from '@/lib/workspace/server/google/crypto';
import { googleOAuthConfig, wsRedirectUri } from '@/lib/workspace/server/google/env';
import { buildAuthUrl } from '@/lib/workspace/server/google/oauth';
import { newNonce, nonceCookie, safeReturnPath, signState, stateExpiry, stateKey } from '@/lib/workspace/server/google/oauthState';
import { isGoogleFeature, scopesForFeature } from '@/lib/workspace/server/google/scopes';
import { loadIntegration, loadSecret } from '@/lib/workspace/server/google/store';
import { assertNotGuest, toHttpError } from '@/lib/workspace/server/google/workspaceOps';
import { isWorkspaceAdmin } from '@/lib/workspace/shared/permissions';

/**
 * GET /api/ws/integrations/google/start?feature=calendar|drive|sheets|gmail|directory&returnTo=/w/…
 * Returns { url } for the browser to open. Incremental authorisation: only the feature's
 * scopes are requested (plus identity), with include_granted_scopes. Sets the one-time
 * nonce cookie that the callback checks.
 */
export async function GET(request: Request) {
  return handle('google.start', async () => {
    const ctx = await getWsContext(request);
    assertNotGuest(ctx);
    const params = new URL(request.url).searchParams;
    const feature = params.get('feature');
    if (!isGoogleFeature(feature)) throw new HttpError(400, 'Unknown Google feature.', 'bad_request');
    if (feature === 'directory' && !isWorkspaceAdmin(ctx.member?.role)) {
      throw new HttpError(403, 'Only workspace admins can connect the Google directory.', 'forbidden');
    }
    const config = googleOAuthConfig();
    if (!config) throw new HttpError(503, 'Google integrations aren’t configured on this server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).', 'google_not_configured');
    try {
      // Refuse before sending anyone to Google if tokens couldn't be stored encrypted.
      encryptionMode();
    } catch (err) {
      throw toHttpError(err);
    }
    let key: Buffer;
    try {
      key = stateKey();
    } catch (err) {
      throw new HttpError(503, err instanceof Error ? err.message : 'OAuth state secret missing.', 'google_not_configured');
    }

    const [integration, secret] = await Promise.all([loadIntegration(ctx.db, ctx.uid), loadSecret(ctx.db, ctx.uid)]);
    const origin = getAppUrl(request);
    const nonce = newNonce();
    const returnTo = safeReturnPath(params.get('returnTo'), `/w/${ctx.workspaceId}/settings/integrations`);
    const state = signState({ uid: ctx.uid, workspaceId: ctx.workspaceId, feature, returnTo, nonce, exp: stateExpiry() }, key);
    const url = buildAuthUrl({
      clientId: config.clientId,
      redirectUri: wsRedirectUri(origin),
      scopes: scopesForFeature(feature),
      state,
      // prompt=consent only when we hold no working refresh token (Google issues one only then).
      forceConsent: !secret || integration?.status !== 'connected',
      loginHint: integration?.email || ctx.email || null,
    });
    const response = NextResponse.json({ url });
    response.headers.append('Set-Cookie', nonceCookie(nonce, origin.startsWith('https://')));
    return response;
  });
}
