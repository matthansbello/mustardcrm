import { NextResponse } from 'next/server';
import { z } from 'zod';
import { APP_NAME } from '@/lib/workspace/shared/config';
import { getWsContext, handle, HttpError, readJson } from '@/lib/workspace/server/context';
import { deleteChatWebhook, loadChatWebhook, postChatMessage } from '@/lib/workspace/server/google/chat';
import { assertCanManageWebhook, toHttpError } from '@/lib/workspace/server/google/workspaceOps';

type Params = { params: Promise<{ webhookId: string }> };

const schema = z.object({ action: z.literal('test') });

async function load(request: Request, params: Params['params']) {
  const { webhookId } = await params;
  const ctx = await getWsContext(request);
  const found = /^[A-Za-z0-9_-]{1,128}$/.test(webhookId) ? await loadChatWebhook(ctx.db, ctx.workspaceId, webhookId) : null;
  if (!found) throw new HttpError(404, 'Webhook not found.', 'not_found');
  await assertCanManageWebhook(ctx, found.hook);
  return { ctx, ...found };
}

/** POST { action: 'test' } — send a test message. */
export async function POST(request: Request, { params }: Params) {
  return handle('google.chat.test', async () => {
    const { ctx, hook, url } = await load(request, params);
    await readJson(request, (d) => schema.parse(d));
    try {
      await postChatMessage(url, `✅ ${APP_NAME} is connected to this space (“${hook.name}”). Test sent by ${ctx.name || ctx.email}.`);
    } catch (err) {
      const mapped = toHttpError(err);
      throw mapped instanceof HttpError ? mapped : new HttpError(502, err instanceof Error ? err.message : 'The test message failed.', 'google_error');
    }
    return NextResponse.json({ ok: true });
  });
}

/** DELETE — remove the webhook (automations using it will fail with a clear error). */
export async function DELETE(request: Request, { params }: Params) {
  return handle('google.chat.delete', async () => {
    const { ctx, hook } = await load(request, params);
    await deleteChatWebhook(ctx.db, hook.id);
    return NextResponse.json({ ok: true });
  });
}
