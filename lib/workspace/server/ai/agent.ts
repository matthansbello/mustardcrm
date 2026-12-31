import 'server-only';
/**
 * Workspace agent flows for the route handlers: one chat turn (proposals only) and the
 * explicit confirm / cancel / undo calls. Core logic: lib/workspace/core/ai/agent.ts.
 */
import {
  AgentActionError,
  agentSystemPrompt,
  cancelAction,
  confirmAction,
  publicAction,
  runAgent,
  undoAction,
  type PublicAgentAction,
} from '@/lib/workspace/core/ai/agent';
import { createAiAccessChecker, dataBlock } from '@/lib/workspace/core/ai';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import type { Page } from '@/lib/workspace/shared/types';
import { HttpError, type WsContext } from '../context';
import { auditSink, createAgentExecutor, createAgentHost, firestoreActionStore } from './agentTools';
import { appendMessages, chatHistory, openChat, updateChatAction } from './chats';
import type { AiGuard } from './guard';
import type { AiStreamWriter } from './stream';

const mapError = (err: unknown): never => {
  if (err instanceof AgentActionError) throw new HttpError(err.status, err.message, err.code);
  throw err;
};

export async function runAgentRequest(
  ctx: WsContext,
  guard: AiGuard,
  input: { message: string; chatId?: string | null; pageId?: string | null },
  out: AiStreamWriter
): Promise<{ chatId: string; actions: PublicAgentAction[]; steps: { tool: string; kind: string; summary: string }[] }> {
  const chat = await openChat(ctx, input.chatId, 'agent', input.message);
  // Tell the model which page the user is looking at (id + title only), when AI may read it.
  let currentPage: string | null = null;
  let context = `Today is ${new Intl.DateTimeFormat('en-CA', { timeZone: guard.timeZone }).format(new Date())} (${guard.timeZone}).`;
  if (input.pageId) {
    const snap = await ctx.db.collection(COLLECTIONS.pages).doc(input.pageId).get();
    const page = snap.exists ? ({ ...(snap.data() as Page), id: snap.id } as Page) : null;
    if (page && page.workspaceId === ctx.workspaceId && !(await guard.access.check(page))) {
      // The title is page content (anyone with edit access can write it), so it goes to the model
      // as delimited data in the user turn, never inside the system instructions.
      context += ` The user is viewing a page (pageId ${page.id}${page.containedDatabaseId ? `, databaseId ${page.containedDatabaseId}` : ''}); its title is in the current-page data block.`;
      currentPage = dataBlock('current-page', page.title || 'Untitled', 300);
    }
  }
  const result = await runAgent({
    provider: guard.provider,
    host: createAgentHost(ctx, guard),
    store: firestoreActionStore(ctx),
    history: chatHistory(chat, 8),
    message: currentPage ? `${input.message}\n\n${currentPage}` : input.message,
    ids: { workspaceId: ctx.workspaceId, uid: ctx.uid, chatId: chat.id },
    newId: () => newId(),
    system: agentSystemPrompt(context),
  });
  await Promise.all(result.usage.map((u) => guard.record(u)));
  out.chunk(result.text);
  const actions = result.actions.map(publicAction);
  await appendMessages(ctx, chat, [
    { role: 'user', text: input.message },
    { role: 'model', text: result.text, steps: result.steps, actions },
  ]);
  return { chatId: chat.id, actions, steps: result.steps };
}

export async function getAgentAction(ctx: WsContext, actionId: string): Promise<PublicAgentAction> {
  const rec = await firestoreActionStore(ctx).get(actionId);
  if (!rec || rec.uid !== ctx.uid || rec.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'That change was not found.', 'not_found');
  return publicAction(rec);
}

/**
 * Confirm / cancel / undo. Confirmation doesn't spend an AI rate token (no model call), but
 * AI must still be on and the user a member: the executor re-checks page permissions and AI
 * access on the live data.
 */
export async function actOnAgentAction(ctx: WsContext, actionId: string, op: 'confirm' | 'cancel' | 'undo'): Promise<PublicAgentAction> {
  if (!ctx.member || ctx.member.role === 'guest') throw new HttpError(403, 'AI features are for workspace members.', 'ai_forbidden');
  const store = firestoreActionStore(ctx);
  const ids = { id: actionId, uid: ctx.uid, workspaceId: ctx.workspaceId };
  if (op === 'cancel') {
    const rec = await cancelAction({ store, ...ids }).catch(mapError);
    const pub = publicAction(rec);
    await updateChatAction(ctx, rec.chatId, pub);
    return pub;
  }
  const ws = await ctx.db.collection(COLLECTIONS.workspaces).doc(ctx.workspaceId).get();
  if (op === 'confirm' && ws.get('settings.aiEnabled') === false) throw new HttpError(403, 'AI is turned off for this workspace.', 'ai_disabled');
  // The executor makes no model calls: it needs only the access checker and time zone.
  const guard = {
    timeZone: (ws.get('settings.timezone') as string | undefined) || DEFAULT_TIMEZONE,
    access: createAiAccessChecker(ctx.db, ctx.principals),
  };
  const executor = createAgentExecutor(ctx, guard);
  const audit = auditSink(ctx);
  const rec = op === 'confirm' ? await confirmAction({ store, executor, audit, ...ids }).catch(mapError) : await undoAction({ store, executor, audit, ...ids }).catch(mapError);
  const pub = publicAction(rec);
  await updateChatAction(ctx, rec.chatId, pub);
  return pub;
}
