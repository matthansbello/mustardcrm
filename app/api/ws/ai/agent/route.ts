import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { runAgentRequest } from '@/lib/workspace/server/ai/agent';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { aiStreamResponse } from '@/lib/workspace/server/ai/stream';

const bodySchema = z.object({
  message: z.string().trim().min(1, 'Type a message.').max(4000),
  chatId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).nullish(),
  pageId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).nullish(),
});

export const maxDuration = 120;

/**
 * POST /api/ws/ai/agent: one agent turn. Read tools run with the caller's permissions; write
 * tools only come back as proposals (`done.actions`, status 'pending') that the user confirms
 * through /api/ws/ai/agent/actions/{id}. Streams NDJSON; `done` = { chatId, actions, steps }.
 */
export async function POST(request: Request) {
  return handle('ai.agent', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => {
      const parsed = bodySchema.safeParse(d);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid request.');
      return parsed.data;
    });
    const guard = await requireAi(ctx, 'agent');
    return aiStreamResponse('ai.agent', (out) => runAgentRequest(ctx, guard, input, out));
  });
}
