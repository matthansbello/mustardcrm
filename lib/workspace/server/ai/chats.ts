import 'server-only';
/**
 * Ask / agent conversations: ws_ai_chats/{chatId}, private to their owner (rules allow the
 * owner to read; only the server writes). Messages live in the doc, capped.
 */
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import type { AiMessage } from '@/lib/workspace/core/ai';
import type { AgentStep, PublicAgentAction } from '@/lib/workspace/core/ai/agent';
import type { AskScope, Citation } from '@/lib/workspace/core/ai/retrieval';
import { HttpError, nowIso, type WsContext } from '../context';

export const MAX_CHAT_MESSAGES = 60;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface AiChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  at: string;
  citations?: Citation[];
  steps?: AgentStep[];
  actions?: PublicAgentAction[];
}

export interface AiChat {
  id: string;
  workspaceId: string;
  uid: string;
  mode: 'ask' | 'agent';
  title: string;
  scope?: AskScope | null;
  messages: AiChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export type AiChatSummary = Pick<AiChat, 'id' | 'mode' | 'title' | 'updatedAt' | 'createdAt'>;

const chats = (ctx: WsContext) => ctx.db.collection(COLLECTIONS.aiChats);

export async function loadChat(ctx: WsContext, chatId: string): Promise<AiChat> {
  if (!SAFE_ID.test(chatId)) throw new HttpError(404, 'Conversation not found.', 'not_found');
  const snap = await chats(ctx).doc(chatId).get();
  const chat = snap.exists ? (snap.data() as AiChat) : null;
  if (!chat || chat.uid !== ctx.uid || chat.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Conversation not found.', 'not_found');
  return chat;
}

/** Existing chat (owned by the caller) or a fresh, unsaved one. */
export async function openChat(ctx: WsContext, chatId: string | null | undefined, mode: AiChat['mode'], firstMessage: string): Promise<AiChat> {
  if (chatId) return loadChat(ctx, chatId);
  const now = nowIso();
  return {
    id: newId(),
    workspaceId: ctx.workspaceId,
    uid: ctx.uid,
    mode,
    title: firstMessage.replace(/\s+/g, ' ').trim().slice(0, 80) || 'New conversation',
    scope: null,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** Text history for the model (last few turns). */
export function chatHistory(chat: AiChat, turns = 6): AiMessage[] {
  return chat.messages.slice(-turns).map((m) => ({ role: m.role, text: m.text }));
}

export async function appendMessages(ctx: WsContext, chat: AiChat, messages: Omit<AiChatMessage, 'id' | 'at'>[], patch: Partial<Pick<AiChat, 'scope'>> = {}): Promise<AiChat> {
  const at = nowIso();
  const next: AiChat = {
    ...chat,
    ...patch,
    messages: [...chat.messages, ...messages.map((m) => ({ ...m, id: newId(12), at }))].slice(-MAX_CHAT_MESSAGES),
    updatedAt: at,
  };
  await chats(ctx).doc(chat.id).set(JSON.parse(JSON.stringify(next)));
  return next;
}

/** Replace the stored copy of an agent action inside a chat (after confirm / undo). */
export async function updateChatAction(ctx: WsContext, chatId: string | null, action: PublicAgentAction): Promise<void> {
  if (!chatId) return;
  const ref = chats(ctx).doc(chatId);
  await ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const chat = snap.exists ? (snap.data() as AiChat) : null;
    if (!chat || chat.uid !== ctx.uid) return;
    const messages = chat.messages.map((m) => (m.actions?.some((a) => a.id === action.id) ? { ...m, actions: m.actions.map((a) => (a.id === action.id ? action : a)) } : m));
    tx.update(ref, { messages: JSON.parse(JSON.stringify(messages)), updatedAt: nowIso() });
  });
}

export async function listChats(ctx: WsContext, limit = 30): Promise<AiChatSummary[]> {
  const snap = await chats(ctx).where('workspaceId', '==', ctx.workspaceId).where('uid', '==', ctx.uid).orderBy('updatedAt', 'desc').limit(limit).select('id', 'mode', 'title', 'updatedAt', 'createdAt').get();
  return snap.docs.map((d) => ({ ...(d.data() as AiChatSummary), id: d.id }));
}

export async function deleteChat(ctx: WsContext, chatId: string): Promise<void> {
  await loadChat(ctx, chatId);
  await chats(ctx).doc(chatId).delete();
}
