import 'server-only';
/**
 * AI in the editor (POST /api/ws/ai/editor). Split in two so the access check happens before
 * the response starts streaming (a refusal is a normal 403/404) and can be tested alone:
 *   prepareEditorAi  checks the page (permissions, inherited "AI excluded", teamspace switch)
 *                    and builds the prompt; nothing reaches the model if it throws;
 *   streamEditorAi   calls the model, streams chunks, records usage.
 */
import { buildEditorPrompt, type EditorAiInput } from '@/lib/workspace/core/ai/editorPrompts';
import type { AiRequest } from '@/lib/workspace/core/ai/provider';
import { HttpError, type WsContext } from '../context';
import { assertAiAllowedOnPage } from './content';
import type { AiGuard } from './guard';
import type { AiStreamWriter } from './stream';

export async function prepareEditorAi(ctx: WsContext, guard: AiGuard, input: EditorAiInput): Promise<AiRequest> {
  const page = await assertAiAllowedOnPage(ctx, guard, input.pageId);
  // The title comes from the stored page, not the client.
  return { ...buildEditorPrompt({ ...input, pageTitle: page.title || input.pageTitle }) };
}

export async function streamEditorAi(guard: AiGuard, request: AiRequest, out: AiStreamWriter, signal: AbortSignal): Promise<{ finishReason: string }> {
  const result = await guard.provider.stream({ ...request, signal }, (text) => out.chunk(text));
  await guard.record(result.usage);
  if (result.finishReason === 'blocked') {
    throw new HttpError(422, 'The AI declined to answer this one. Try rewording it.', 'ai_blocked');
  }
  return { finishReason: result.finishReason };
}
