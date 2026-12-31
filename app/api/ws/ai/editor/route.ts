import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { editorAiFeature, editorAiInputSchema } from '@/lib/workspace/core/ai/editorPrompts';
import { prepareEditorAi, streamEditorAi } from '@/lib/workspace/server/ai/editor';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { aiStreamResponse } from '@/lib/workspace/server/ai/stream';

/**
 * POST /api/ws/ai/editor: an editor AI action (improve, translate, continue…) or a page draft
 * from a prompt ('draft_page'). Streams NDJSON (see lib/workspace/server/ai/stream.ts); the
 * client shows it as a suggestion to accept, retry, insert below or discard.
 */
export async function POST(request: Request) {
  return handle('ai.editor', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => {
      const parsed = editorAiInputSchema.safeParse(d);
      // The first issue reads well on its own ("Select some text first.").
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid request.');
      return parsed.data;
    });
    const guard = await requireAi(ctx, editorAiFeature(input.action));
    const req = await prepareEditorAi(ctx, guard, input);
    return aiStreamResponse('ai.editor', (out, signal) => streamEditorAi(guard, req, out, signal));
  });
}
