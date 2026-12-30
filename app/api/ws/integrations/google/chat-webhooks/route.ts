import { NextResponse } from 'next/server';
import { z } from 'zod';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { ChatWebhook } from '@/lib/workspace/shared/types';
import { getWsContext, handle, HttpError, readJson } from '@/lib/workspace/server/context';
import { createChatWebhook, validateChatWebhookUrl } from '@/lib/workspace/server/google/chat';
import { assertCanManageWebhook } from '@/lib/workspace/server/google/workspaceOps';

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const schema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.string().min(1).max(2000),
  teamspaceId: id.nullish(),
  databaseId: id.nullish(),
});

/** GET — the workspace's Google Chat webhooks (names and scopes only; URLs stay server-side). */
export async function GET(request: Request) {
  return handle('google.chat.list', async () => {
    const ctx = await getWsContext(request);
    const snap = await ctx.db.collection(COLLECTIONS.chatWebhooks).where('workspaceId', '==', ctx.workspaceId).limit(500).get();
    const webhooks = snap.docs.map((d) => d.data() as ChatWebhook).sort((a, b) => a.name.localeCompare(b.name));
    return NextResponse.json({ webhooks });
  });
}

/** POST { name, url, teamspaceId? | databaseId? } — add a webhook (admins, or editors of the scope). */
export async function POST(request: Request) {
  return handle('google.chat.create', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));
    if (input.teamspaceId && input.databaseId) throw new HttpError(400, 'Choose a teamspace or a database, not both.', 'bad_request');
    const scope = { teamspaceId: input.teamspaceId || null, databaseId: input.databaseId || null };
    await assertCanManageWebhook(ctx, scope);
    try {
      validateChatWebhookUrl(input.url);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : 'Invalid webhook URL.', 'bad_request');
    }
    const webhook = await createChatWebhook(ctx.db, { workspaceId: ctx.workspaceId, name: input.name, url: input.url, ...scope, createdBy: ctx.uid });
    return NextResponse.json({ webhook }, { status: 201 });
  });
}
