import { NextResponse } from 'next/server';
import { google } from 'googleapis';
import { adminDb } from '@/lib/firebase/admin';
import { encryptToken, verifyOAuthState } from '@/lib/crypto';
import { getAppUrl, getGoogleRedirectUri } from '@/lib/appUrl';
import { oauthNonceMatches } from '@/lib/auth/oauthNonce';

function getOAuthClient(request: Request) {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = getGoogleRedirectUri(request);

  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth credentials not configured');
  }

  return {
    oauth2Client: new google.auth.OAuth2(clientId, clientSecret, redirectUri),
    redirectUri,
  };
}

/**
 * Google OAuth redirect callback (GET with ?code=).
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const stateRaw = searchParams.get('state');
  const error = searchParams.get('error');
  const appUrl = getAppUrl(request);

  if (error) {
    return NextResponse.redirect(`${appUrl}/settings?gmail=error&reason=${encodeURIComponent(error)}`);
  }

  if (!code || !stateRaw) {
    return NextResponse.redirect(`${appUrl}/settings?gmail=error&reason=missing_code`);
  }

  const state = verifyOAuthState(stateRaw);
  if (!state) {
    return NextResponse.redirect(`${appUrl}/settings?gmail=error&reason=invalid_state`);
  }
  if (state.provider && state.provider !== 'gmail') {
    return NextResponse.redirect(`${appUrl}/settings?gmail=error&reason=invalid_state`);
  }
  // The browser finishing the flow must be the one that started it (see lib/auth/oauthNonce.ts).
  if (!oauthNonceMatches(request, state.nonce)) {
    return NextResponse.redirect(`${appUrl}/settings?gmail=error&reason=session_mismatch`);
  }
  const userId = state.userId || '';
  const orgId = state.orgId || '';

  if (!userId || !orgId) {
    return NextResponse.redirect(`${appUrl}/settings?gmail=error&reason=missing_state`);
  }

  try {
    const { oauth2Client } = getOAuthClient(request);
    const { tokens } = await oauth2Client.getToken(code);

    if (!tokens.refresh_token && !tokens.access_token) {
      return NextResponse.redirect(`${appUrl}/settings?gmail=error&reason=no_tokens`);
    }

    const encryptedRefreshToken = tokens.refresh_token
      ? encryptToken(tokens.refresh_token)
      : undefined;
    const encryptedAccessToken = tokens.access_token
      ? encryptToken(tokens.access_token)
      : undefined;

    const existing = await adminDb.collection('tokens').doc(userId).get();
    const existingData = existing.data() || {};
    // Only reuse a previous *Gmail* refresh token — never a Zoho one when switching providers.
    const previousGmailRefresh =
      (existingData.provider || 'gmail') === 'gmail' ? existingData.encryptedRefreshToken : undefined;
    const refresh = encryptedRefreshToken || previousGmailRefresh;
    if (!refresh) {
      return NextResponse.redirect(`${appUrl}/settings?gmail=error&reason=no_refresh_token`);
    }

    // Which Gmail address was authorised (may differ from the sign-in email).
    let gmailAddress: string | null = null;
    try {
      if (tokens.access_token) {
        gmailAddress = (await oauth2Client.getTokenInfo(tokens.access_token)).email?.toLowerCase() || null;
      }
    } catch {
      // Optional — falls back to the sign-in email when sending
    }

    // Full overwrite (no merge) so fields from a previous Zoho connection don't linger.
    await adminDb.collection('tokens').doc(userId).set({
      userId,
      orgId,
      provider: 'gmail',
      encryptedRefreshToken: refresh,
      encryptedAccessToken: encryptedAccessToken || null,
      expiresAt: tokens.expiry_date || null,
      scope: tokens.scope || 'gmail.send gmail.readonly',
      fromAddress: gmailAddress,
      updatedAt: new Date().toISOString(),
    });

    await adminDb
      .collection('organizations')
      .doc(orgId)
      .collection('users')
      .doc(userId)
      .set(
        {
          inboxStatus: 'connected',
          mailProvider: 'gmail',
          sendingEmail: gmailAddress,
          lastConnectedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );

    // Prefer returning users to onboarding step 3 if they came from there
    const returnTo = state.returnTo || '/onboarding?gmail=connected';
    const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/settings?gmail=connected';
    return NextResponse.redirect(`${appUrl}${safeReturn}`);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'token_exchange_failed';
    console.error('OAuth callback error:', message);
    return NextResponse.redirect(
      `${appUrl}/settings?gmail=error&reason=${encodeURIComponent(message)}`
    );
  }
}
