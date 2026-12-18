import { NextResponse } from 'next/server';
import { getWsContext, handle, memberDocId, nowIso, readJson } from '@/lib/workspace/server/context';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { preferencesSchema } from '@/lib/workspace/shared/schemas';

/** POST /api/ws/me/preferences: the caller's notification preferences. */
export async function POST(request: Request) {
  return handle('me.preferences', async () => {
    const ctx = await getWsContext(request);
    const prefs = await readJson(request, (d) => preferencesSchema.parse(d));
    await ctx.db
      .collection(COLLECTIONS.members)
      .doc(memberDocId(ctx.workspaceId, ctx.uid))
      .update({ notificationPrefs: prefs, updatedAt: nowIso(), updatedBy: ctx.uid });
    return NextResponse.json({ ok: true });
  });
}
