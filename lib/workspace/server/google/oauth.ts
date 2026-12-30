/**
 * Google OAuth 2.0 endpoints (web-server flow) over fetch. The code exchange and refreshes
 * happen only on the server; the client secret and refresh tokens never leave it.
 * Framework-free.
 */
import { googleForm, googleJson } from './http';
import type { GoogleOAuthConfig } from './env';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  id_token?: string;
}

export interface AuthUrlInput {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  /** True when we hold no refresh token yet: forces the consent screen so Google issues one. */
  forceConsent: boolean;
  loginHint?: string | null;
}

/** Consent URL with incremental authorisation (include_granted_scopes) and offline access. */
export function buildAuthUrl(input: AuthUrlInput): string {
  const u = new URL(AUTH_URL);
  u.searchParams.set('client_id', input.clientId);
  u.searchParams.set('redirect_uri', input.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', input.scopes.join(' '));
  u.searchParams.set('state', input.state);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('include_granted_scopes', 'true');
  if (input.forceConsent) u.searchParams.set('prompt', 'consent');
  if (input.loginHint) u.searchParams.set('login_hint', input.loginHint);
  return u.toString();
}

export function exchangeCode(config: GoogleOAuthConfig, code: string, redirectUri: string): Promise<TokenResponse> {
  return googleForm<TokenResponse>(TOKEN_URL, {
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
}

/**
 * New access token from a refresh token. `scopes` asks Google for a down-scoped token (a
 * subset of what was granted), used when a token is handed to the browser (Google Picker).
 */
export function refreshAccessToken(config: GoogleOAuthConfig, refreshToken: string, scopes?: string[]): Promise<TokenResponse> {
  return googleForm<TokenResponse>(TOKEN_URL, {
    refresh_token: refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: 'refresh_token',
    ...(scopes?.length ? { scope: scopes.join(' ') } : {}),
  });
}

/** Revoke a token at Google (revoking the refresh token revokes all its access tokens). */
export async function revokeToken(token: string): Promise<void> {
  await googleForm<unknown>(REVOKE_URL, { token });
}

export interface GoogleUserInfo {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export function fetchUserInfo(accessToken: string): Promise<GoogleUserInfo> {
  return googleJson<GoogleUserInfo>(USERINFO_URL, { token: accessToken });
}
