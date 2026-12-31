'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Bot, History, Loader2, MessageSquarePlus, Search, Send, Sparkles, Square, Trash2, Wrench, X } from 'lucide-react';
import { aiErrorMessage, streamAi } from '@/lib/workspace/client/aiApi';
import { refreshAiStatus, useAiStatus, aiPageBlock } from '@/lib/workspace/client/aiStatus';
import { aiChatApi, useAiPanel, type AgentAction, type AgentStep, type ChatCitation, type ChatMessage, type ChatSummary } from '@/lib/workspace/client/aiPanel';
import { relativeTime } from '@/lib/workspace/client/format';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { pageHref } from '@/lib/workspace/client/tree';
import { AgentActionCard } from './AgentActionCard';

/**
 * Ask the workspace + workspace agent (notionprd.md §9.2.2 / §9.2.6): a right-hand panel with
 * conversation history, a scope selector ("only this page / teamspace"), clickable numbered
 * citations, and — in Agent mode — proposal cards that need explicit confirmation.
 * Opened from the sidebar ("Ask AI") or ⌘J; mounted lazily by WorkspaceShell.
 */

type ScopeChoice = 'workspace' | 'page' | 'teamspace';

/** Answer text with [n] markers turned into links to the cited pages. */
function AnswerText({ text, citations }: { text: string; citations?: ChatCitation[] }) {
  const byN = new Map((citations ?? []).map((c) => [c.n, c]));
  const parts = text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g);
  return (
    <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
      {parts.map((part, i) => {
        const m = /^\[(\d+(?:\s*,\s*\d+)*)\]$/.exec(part);
        if (!m) return <React.Fragment key={i}>{part}</React.Fragment>;
        return (
          <React.Fragment key={i}>
            {m[1].split(',').map((s) => {
              const c = byN.get(Number(s.trim()));
              return c ? (
                <Link key={s} href={c.url} title={c.title} className="mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded bg-accent-soft px-1 align-super text-[10px] font-semibold text-accent-fg hover:underline">
                  {c.n}
                </Link>
              ) : (
                <span key={s}>[{s.trim()}]</span>
              );
            })}
          </React.Fragment>
        );
      })}
    </div>
  );
}

function Citations({ citations }: { citations: ChatCitation[] }) {
  const shown = citations.filter((c) => c.cited);
  const list = shown.length ? shown : citations;
  if (!list.length) return null;
  return (
    <div className="mt-2 space-y-1">
      <p className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">Sources</p>
      <ol className="space-y-0.5">
        {list.map((c) => (
          <li key={c.n}>
            <Link href={c.url} className="flex items-center gap-1.5 rounded px-1 py-0.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg">
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded bg-surface-2 px-1 text-[10px] font-semibold">{c.n}</span>
              <span className="truncate">{c.title}</span>
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Steps({ steps }: { steps: AgentStep[] }) {
  const reads = steps.filter((s) => s.kind !== 'write');
  if (!reads.length) return null;
  return (
    <ul className="mb-1.5 space-y-0.5">
      {reads.map((s, i) => (
        <li key={i} className={`flex items-center gap-1.5 text-[11px] ${s.kind === 'error' ? 'text-rose-300' : 'text-fg-subtle'}`}>
          <Wrench className="h-3 w-3" aria-hidden="true" /> {s.summary}
        </li>
      ))}
    </ul>
  );
}

export function AiChatPanel() {
  const { mode, chatId: initialChatId, close, show } = useAiPanel();
  const status = useAiStatus();
  const params = useParams<{ pageId?: string }>();
  const pageId = params?.pageId ?? null;
  const page = useWorkspaceStore((s) => (pageId ? s.pages[pageId] : undefined));
  const pages = useWorkspaceStore((s) => s.pages);
  const teamspaces = useWorkspaceStore((s) => s.teamspaces);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const teamspace = page?.teamspaceId ? teamspaces.find((t) => t.id === page.teamspaceId) : undefined;
  const pageBlocked = page ? aiPageBlock(page, pages, teamspaces) : null;

  const [chatId, setChatId] = useState<string | null>(initialChatId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [scope, setScope] = useState<ScopeChoice>('workspace');
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<ChatSummary[] | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [mode]);
  useEffect(() => endRef.current?.scrollIntoView({ block: 'end' }), [messages, streaming]);
  // Scope options depend on the page in view.
  useEffect(() => {
    if ((scope === 'page' && (!page || pageBlocked)) || (scope === 'teamspace' && !teamspace)) setScope('workspace');
  }, [scope, page, pageBlocked, teamspace]);

  const loadChat = useCallback(
    async (id: string) => {
      setError(null);
      try {
        const { chat } = await aiChatApi.get(id);
        setChatId(chat.id);
        setMessages(chat.messages);
        show(chat.mode, chat.id);
        setHistoryOpen(false);
      } catch (err) {
        setError(aiErrorMessage(err));
      }
    },
    [show]
  );

  useEffect(() => {
    if (initialChatId) void loadChat(initialChatId);
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openHistory = async () => {
    setHistoryOpen((v) => !v);
    try {
      setHistory((await aiChatApi.list()).chats);
    } catch (err) {
      setError(aiErrorMessage(err));
    }
  };

  const newChat = () => {
    abortRef.current?.abort();
    setChatId(null);
    setMessages([]);
    setError(null);
    setHistoryOpen(false);
    show(undefined, null);
    inputRef.current?.focus();
  };

  const switchMode = (m: 'ask' | 'agent') => {
    if (m === mode) return;
    newChat();
    show(m, null);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    setError(null);
    setBusy(true);
    setStreaming('');
    const optimistic: ChatMessage = { id: `local-${Date.now()}`, role: 'user', text, at: new Date().toISOString() };
    setMessages((m) => [...m, optimistic]);
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      if (mode === 'ask') {
        const body = {
          question: text,
          chatId,
          scope: scope === 'page' && pageId ? { type: 'page', pageId } : scope === 'teamspace' && teamspace ? { type: 'teamspace', teamspaceId: teamspace.id } : { type: 'workspace' },
        };
        const done = await streamAi('/api/ws/ai/ask', body, { onChunk: (_t, full) => setStreaming(full), signal: abort.signal });
        setChatId(String(done.chatId));
        setMessages((m) => [...m, { id: `a-${Date.now()}`, role: 'model', text: done.text, at: new Date().toISOString(), citations: (done.citations as ChatCitation[]) ?? [] }]);
      } else {
        const done = await streamAi('/api/ws/ai/agent', { message: text, chatId, pageId }, { onChunk: (_t, full) => setStreaming(full), signal: abort.signal });
        setChatId(String(done.chatId));
        setMessages((m) => [
          ...m,
          { id: `a-${Date.now()}`, role: 'model', text: done.text, at: new Date().toISOString(), steps: (done.steps as AgentStep[]) ?? [], actions: (done.actions as AgentAction[]) ?? [] },
        ]);
      }
    } catch (err) {
      setError(aiErrorMessage(err));
      void refreshAiStatus();
    } finally {
      setBusy(false);
      setStreaming('');
      abortRef.current = null;
    }
  };

  const updateAction = (next: AgentAction) =>
    setMessages((list) => list.map((m) => (m.actions?.some((a) => a.id === next.id) ? { ...m, actions: m.actions.map((a) => (a.id === next.id ? next : a)) } : m)));

  const unavailable = status && !status.available;
  const placeholder = mode === 'ask' ? 'Ask a question about your workspace…' : 'Ask the agent to find or change something…';
  const suggestions = useMemo(
    () => (mode === 'ask' ? ['What did we decide about pricing?', 'Summarise this week’s meeting notes', 'Who owns the onboarding project?'] : ['Add a task “Send invoice” due Friday to my tasks', 'Create a page with an agenda for Monday’s standup']),
    [mode]
  );

  return (
    <aside aria-label="Ask AI" className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[420px] flex-col border-l border-line bg-canvas shadow-popover">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-2">
        <div role="tablist" aria-label="Mode" className="flex gap-0.5">
          {(['ask', 'agent'] as const).map((m) => (
            <button
              key={m}
              role="tab"
              type="button"
              aria-selected={mode === m}
              onClick={() => switchMode(m)}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] ${mode === m ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'}`}
            >
              {m === 'ask' ? <Search className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
              {m === 'ask' ? 'Ask' : 'Agent'}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-0.5">
          <button type="button" onClick={() => void openHistory()} className="btn btn-ghost btn-icon btn-sm" aria-label="Conversation history" aria-expanded={historyOpen} title="History">
            <History className="h-4 w-4" />
          </button>
          <button type="button" onClick={newChat} className="btn btn-ghost btn-icon btn-sm" aria-label="New conversation" title="New conversation">
            <MessageSquarePlus className="h-4 w-4" />
          </button>
          <button type="button" onClick={close} className="btn btn-ghost btn-icon btn-sm" aria-label="Close AI panel" title="Close (Esc)">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {historyOpen && (
        <div className="max-h-72 shrink-0 overflow-y-auto border-b border-line p-2">
          {!history && <Loader2 className="mx-auto my-3 h-4 w-4 animate-spin text-fg-subtle" />}
          {history?.length === 0 && <p className="px-2 py-3 text-sm text-fg-subtle">No conversations yet.</p>}
          {history?.map((c) => (
            <div key={c.id} className="group flex items-center gap-1 rounded-md hover:bg-surface-2">
              <button type="button" onClick={() => void loadChat(c.id)} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left">
                {c.mode === 'agent' ? <Bot className="h-3.5 w-3.5 shrink-0 text-fg-subtle" /> : <Search className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />}
                <span className="truncate text-sm text-fg">{c.title}</span>
                <span className="ml-auto shrink-0 text-[11px] text-fg-subtle">{relativeTime(c.updatedAt)}</span>
              </button>
              <button
                type="button"
                aria-label={`Delete “${c.title}”`}
                className="btn btn-ghost btn-icon btn-sm opacity-0 group-hover:opacity-100 focus:opacity-100"
                onClick={async () => {
                  await aiChatApi.remove(c.id).catch(() => undefined);
                  setHistory((h) => h?.filter((x) => x.id !== c.id) ?? null);
                  if (chatId === c.id) newChat();
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
        {unavailable && (
          <p className="alert alert-info text-sm">
            {!status.enabled ? 'AI is turned off for this workspace.' : !status.allowedForRole ? 'AI features are for workspace members.' : 'AI isn’t set up yet. An admin needs to add a Gemini API key.'}
          </p>
        )}
        {!messages.length && !busy && !unavailable && (
          <div className="space-y-3 pt-6 text-center">
            <Sparkles className="mx-auto h-6 w-6 text-accent-fg" aria-hidden="true" />
            <p className="text-sm text-fg-muted">
              {mode === 'ask'
                ? 'Answers come only from pages you can open, with links to the sources.'
                : 'The agent can look things up and propose changes. Nothing changes until you confirm.'}
            </p>
            <div className="flex flex-col items-center gap-1.5">
              {suggestions.map((s) => (
                <button key={s} type="button" onClick={() => setInput(s)} className="rounded-full border border-line px-3 py-1 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="ml-8 rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg whitespace-pre-wrap break-words">
              {m.text}
            </div>
          ) : (
            <div key={m.id} className="space-y-2">
              {m.steps && <Steps steps={m.steps} />}
              <AnswerText text={m.text} citations={m.citations} />
              {m.citations && m.citations.length > 0 && <Citations citations={m.citations} />}
              {m.actions?.map((a) => <AgentActionCard key={a.id} action={a} onChange={updateAction} />)}
            </div>
          )
        )}
        {busy && (
          <div className="space-y-2">
            {streaming ? (
              <AnswerText text={streaming} />
            ) : (
              <p className="flex items-center gap-2 text-sm text-fg-subtle">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {mode === 'ask' ? 'Searching your pages…' : 'Working…'}
              </p>
            )}
          </div>
        )}
        {error && <p className="alert alert-error text-sm">{error}</p>}
        <div ref={endRef} />
      </div>

      <form
        className="shrink-0 space-y-2 border-t border-line p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {mode === 'ask' && (
          <label className="flex items-center gap-2 text-xs text-fg-subtle">
            Search
            <select value={scope} onChange={(e) => setScope(e.target.value as ScopeChoice)} className="input h-7 w-auto py-0 text-xs" aria-label="Search scope">
              <option value="workspace">the whole workspace</option>
              {page && !pageBlocked && <option value="page">only this page</option>}
              {teamspace && teamspace.aiEnabled !== false && <option value="teamspace">only {teamspace.name}</option>}
            </select>
            {scope === 'page' && page && (
              <Link href={pageHref(workspaceId, page.id)} className="truncate text-fg-muted hover:underline">
                {page.title || 'Untitled'}
              </Link>
            )}
          </label>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              } else if (e.key === 'Escape') {
                close();
              }
            }}
            rows={2}
            maxLength={mode === 'ask' ? 2000 : 4000}
            placeholder={placeholder}
            aria-label={placeholder}
            disabled={!!unavailable}
            className="input min-h-[44px] flex-1 resize-none py-2 text-sm"
          />
          {busy ? (
            <button type="button" className="btn btn-secondary btn-icon" onClick={() => abortRef.current?.abort()} aria-label="Stop">
              <Square className="h-4 w-4" />
            </button>
          ) : (
            <button type="submit" className="btn btn-primary btn-icon" disabled={!input.trim() || !!unavailable} aria-label="Send">
              <Send className="h-4 w-4" />
            </button>
          )}
        </div>
        <p className="text-[11px] text-fg-subtle">
          AI can make mistakes. Check the sources. <span className="kbd">⌘J</span> toggles this panel.
        </p>
      </form>
    </aside>
  );
}
