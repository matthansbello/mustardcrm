import { NextResponse } from 'next/server';
import { z } from 'zod';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { calendarWebhookUrl, appBaseUrl } from '@/lib/workspace/server/google/env';
import { listSyncRecords, stopChannelsOf } from '@/lib/workspace/server/google/calendarSync';
import { decryptSecret } from '@/lib/workspace/server/google/crypto';
import { revokeToken } from '@/lib/workspace/server/google/oauth';
import { GOOGLE_FEATURES } from '@/lib/workspace/server/google/scopes';
import { integrationId, loadIntegration, loadSecret, secretAad } from '@/lib/workspace/server/google/store';
import { clearTokenCache } from '@/lib/workspace/server/google/tokens';

const schema = z.object({ feature: z.enum(GOOGLE_FEATURES as [string, ...string[]]).optional() });

/**
 * POST /api/ws/integrations/google/disconnect  { feature? }
 *  - with `feature`: turn that feature off for this member (Google has no per-scope revoke;
 *    the grant stays until a full disconnect).
 *  - without: stop the member's Calendar push channels, revoke the token at Google, delete
 *    the encrypted secret and mark the integration revoked.
 */
export async function POST(request: Request) {
  return handle('google.disconnect', async () => {
    const ctx = await getWsContext(request);
    const { feature } = await readJson(request, (d) => schema.parse(d ?? {}));
    const integration = await loadIntegration(ctx.db, ctx.uid);
    const ref = ctx.db.collection(COLLECTIONS.integrations).doc(integrationId(ctx.uid));

    if (feature) {
      if (integration) await ref.update({ features: integration.features.filter((f) => f !== feature) });
      clearTokenCache(ctx.uid);
      return NextResponse.json({ ok: true });
    }

    // Channels need a working token to stop, so they go first.
    await stopChannelsOf({ db: ctx.db, appUrl: appBaseUrl(), webhookUrl: calendarWebhookUrl() }, ctx.uid).catch(() => 0);
    const secret = await loadSecret(ctx.db, ctx.uid);
    let revoked = false;
    if (secret) {
      try {
        await revokeToken(await decryptSecret(secret.refreshToken, secretAad(ctx.uid)));
        revoked = true;
      } catch {
        // Already revoked at Google, or the key changed: deleting the secret still disconnects.
      }
    }
    const batch = ctx.db.batch();
    batch.delete(ctx.db.collection(COLLECTIONS.oauthSecrets).doc(integrationId(ctx.uid)));
    if (integration) batch.update(ref, { status: 'revoked', scopes: [], features: [], lastError: null });
    // Calendar syncs that ran on this account stop; show why.
    for (const r of (await listSyncRecords(ctx.db)).filter((x) => x.config.ownerUid === ctx.uid)) {
      batch.set(ctx.db.collection(COLLECTIONS.integrationSecrets).doc(r.id), { lastError: 'The calendar owner disconnected Google. Turn sync on again to use another account.' }, { merge: true });
    }
    await batch.commit();
    clearTokenCache(ctx.uid);
    return NextResponse.json({ ok: true, revokedAtGoogle: revoked });
  });
}
