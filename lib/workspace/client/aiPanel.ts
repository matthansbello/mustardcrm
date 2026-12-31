'use client';
/**
 * Open state of the Ask / Agent panel (components/workspace/ai/AiChatPanel). Any entry point
 * (sidebar, page top bar, ⌘J) calls `openAiPanel()`; WorkspaceShell mounts the panel lazily.
 */
import { create } from 'zustand';
import { aiRequest } from './aiApi';
import { wsRequest } from './api';

export type AiPanelMode = 'ask' | 'agent';

interface AiPanelState {
  open: boolean;
  mode: AiPanelMode;
  /** Chat to open (from history), or null for a new conversation. */
  chatId: string | null;
  show: (mode?: AiPanelMode, chatId?: string | null) => void;
  toggle: () => void;
  close: () => void;
}

export const useAiPanel = create<AiPanelState>((set, get) => ({
  open: false,
  mode: 'ask',
  chatId: null,
  show: (mode, chatId) => set({ open: true, mode: mode ?? get().mode, ...(chatId !== undefined ? { chatId } : {}) }),
  toggle: () => set({ open: !get().open }),
  close: () => set({ open: false }),
}));

export const openAiPanel = (mode?: AiPanelMode) => useAiPanel.getState().show(mode);

// --- API -------------------------------------------------------------------------------

export interface ChatCitation {
  n: number;
  pageId: string;
  title: string;
  url: string;
  cited: boolean;
}

export interface PreviewBlock {
  type: string;
  text: string;
}

export type AgentPreview =
  | { kind: 'page'; parentLabel: string; title: string; blocks: PreviewBlock[] }
  | { kind: 'blocks'; pageId: string; pageTitle: string; mode: 'append' | 'replace'; before: PreviewBlock[]; after: PreviewBlock[] }
  | { kind: 'rows'; databaseId: string; databaseTitle: string; rows: { title: string; fields: { name: string; value: string }[] }[] }
  | { kind: 'properties'; databaseId: string; databaseTitle: string; rows: { rowId: string; title: string; fields: { name: string; before: string; after: string }[] }[] }
  | { kind: 'event'; title: string; start: string; end: string | null; description: string; attendees: string[]; calendarId: string };

export interface AgentAction {
  id: string;
  tool: string;
  summary: string;
  preview: AgentPreview;
  status: 'pending' | 'executing' | 'executed' | 'failed' | 'cancelled' | 'expired' | 'undoing' | 'undone';
  createdAt: string;
  expiresAt: string;
  executedAt: string | null;
  result: Record<string, unknown> | null;
  undoable: boolean;
  error: string | null;
}

export interface AgentStep {
  tool: string;
  kind: 'read' | 'write' | 'error';
  summary: string;
  actionId?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  at: string;
  citations?: ChatCitation[];
  steps?: AgentStep[];
  actions?: AgentAction[];
}

export interface ChatSummary {
  id: string;
  mode: AiPanelMode;
  title: string;
  updatedAt: string;
}

export interface Chat extends ChatSummary {
  messages: ChatMessage[];
  scope?: { type: 'workspace' } | { type: 'page'; pageId: string } | { type: 'teamspace'; teamspaceId: string } | null;
}

export const aiChatApi = {
  list: () => wsRequest<{ chats: ChatSummary[] }>('/api/ws/ai/chats'),
  get: (chatId: string) => wsRequest<{ chat: Chat }>(`/api/ws/ai/chats/${encodeURIComponent(chatId)}`),
  remove: (chatId: string) => wsRequest<{ ok: true }>(`/api/ws/ai/chats/${encodeURIComponent(chatId)}`, { method: 'DELETE' }),
  action: (actionId: string, op: 'confirm' | 'cancel' | 'undo') => aiRequest<{ action: AgentAction }>(`/api/ws/ai/agent/actions/${encodeURIComponent(actionId)}`, { op }),
};
