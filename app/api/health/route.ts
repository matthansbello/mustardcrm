import { NextResponse } from 'next/server';
import { describeStartupError, nodeVersionInfo, safeErrorSummary } from '@/lib/serverRuntime';
import { getAppUrl, getGoogleRedirectUri, getZohoRedirectUri } from '@/lib/appUrl';
import { defaultAccountsServer } from '@/lib/email/providers/zoho';
import { secretMatches } from '@/lib/security/secret';

export const dynamic = 'force-dynamic';

/**
 * Server configuration check for administrators — reports which settings are present
 * (names only, never values) and whether Firestore is reachable with the Admin key.
 *
 *   https://<your-site>/api/health?key=<CRON_SECRET>
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const provided = new URL(request.url).searchParams.get('key') || request.headers.get('x-cron-secret');
  // `?key=` stays for opening this in a browser; prefer the header (URLs end up in logs).
  if (!secretMatches(provided, secret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const present = (name: string) => Boolean((process.env[name] || '').trim());
  const env = Object.fromEntries(
    [
      'FIREBASE_PROJECT_ID',
      'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
      'FIREBASE_SERVICE_ACCOUNT',
      'FIREBASE_CLIENT_EMAIL',
      'FIREBASE_PRIVATE_KEY',
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REDIRECT_URI',
      'ZOHO_CLIENT_ID',
      'ZOHO_CLIENT_SECRET',
      'ZOHO_REDIRECT_URI',
      'NEXT_PUBLIC_APP_URL',
      'TOKEN_ENCRYPTION_KEY',
      'MUSTARD_ADMIN_EMAILS',
    ].map((name) => [name, present(name) ? 'set' : 'missing'])
  );

  const runtime = nodeVersionInfo();

  // Loaded here (not at the top) so this report still works when the Admin SDK can't start.
  let firebaseAdmin: Record<string, unknown>;
  let firestore = 'ok';
  try {
    const { adminDb, adminCredentialInfo, describeAdminCredentialError } = await import('@/lib/firebase/admin');
    try {
      await adminDb.collection('organizations').limit(1).get();
    } catch (err) {
      firestore = describeAdminCredentialError(err) || safeErrorSummary(err);
    }
    firebaseAdmin = {
      credentialsFrom: adminCredentialInfo.source,
      missing: adminCredentialInfo.missing,
      keyRejected: adminCredentialInfo.initError,
      firestore,
    };
  } catch (err) {
    firestore = 'not started';
    firebaseAdmin = { loadError: safeErrorSummary(err), advice: describeStartupError(err), firestore };
  }

  return NextResponse.json({
    ok: firestore === 'ok' && runtime.supported,
    runtime,
    firebaseAdmin,
    gmailOAuth: { appUrl: getAppUrl(request), redirectUri: getGoogleRedirectUri(request) },
    zohoOAuth: {
      configured: present('ZOHO_CLIENT_ID') && present('ZOHO_CLIENT_SECRET'),
      redirectUri: getZohoRedirectUri(request),
      accountsServer: defaultAccountsServer(),
    },
    env,
  });
}
