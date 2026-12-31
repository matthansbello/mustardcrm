import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { runAsk } from '@/lib/workspace/server/ai/ask';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { aiStreamResponse } from '@/lib/workspace/server/ai/stream';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const bodySchema = z.object({
  question: z.string().trim().min(1, 'Ask a question.').max(2000),
  chatId: id.nullish(),
  scope: z
    .discriminatedUnion('type', [
      z.object({ type: z.literal('workspace') }),
      z.object({ type: z.literal('page'), pageId: id }),
      z.object({ type: z.literal('teamspace'), teamspaceId: id }),
    ])
    .default({ type: 'workspace' }),
});

/**
 * POST /api/ws/ai/ask: Ask the workspace (RAG). Streams the answer as NDJSON; the final
 * `done` event carries `{ chatId, citations: [{ n, pageId, title, url, cited }], found }`.
 * Only pages the caller can view (and that aren't AI-excluded) are used — see
 * lib/workspace/core/ai/retrieval.ts.
 */
export async function POST(request: Request) {
  return handle('ai.ask', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => {
      const parsed = bodySchema.safeParse(d);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid request.');
      return parsed.data;
    });
    const guard = await requireAi(ctx, 'ask');
    return aiStreamResponse('ai.ask', (out, signal) => runAsk(ctx, guard, input, out, signal));
  });
}
