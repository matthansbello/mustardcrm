'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Archive, CornerDownLeft, Loader2, Search, Sparkles } from 'lucide-react';
import { PageIcon } from './PageIcon';
import { wsApi } from '@/lib/workspace/client/api';
import { useRecents } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { useAiStatus } from '@/lib/workspace/client/aiStatus';
import dynamic from 'next/dynamic';
import { breadcrumb, pageHref } from '@/lib/workspace/client/tree';
import type { PageIcon as PageIconValue } from '@/lib/workspace/shared/types';

/** Smart search (Phase 4, §9.2.7), loaded only when used. */
const AiSearchPanel = dynamic(() => import('./ai/AiSearchPanel').then((m) => m.AiSearchPanel), { ssr: false });

interface Hit {
  id: string;
  title: string;
  icon: PageIconValue | null;
  path: string[];
  snippet?: string;
  isDatabase: boolean;
  archived?: boolean;
}

/** ⌘K / Ctrl+K: recent pages, instant title matches, then server results (ACL-filtered). */
export function QuickFind({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const pages = useWorkspaceStore((s) => s.pages);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const recents = useRecents(8);
  const [q, setQ] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [remote, setRemote] = useState<Hit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const aiAvailable = !!useAiStatus()?.available;
  const [aiQuery, setAiQuery] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setRemote(null);
    setActive(0);
    setAiQuery(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  // Server search (rows + preview text), debounced.
  useEffect(() => {
    if (!open || !q.trim()) {
      setRemote(null);
      return;
    }
    setLoading(true);
    const handle = setTimeout(() => {
      wsApi
        .search(q, includeArchived)
        .then(({ hits }) =>
          setRemote(hits.map((h) => ({ id: h.id, title: h.title, icon: h.icon, path: h.path, snippet: h.snippet, isDatabase: h.isDatabaseContainer, archived: h.archived })))
        )
        .catch(() => setRemote([]))
        .finally(() => setLoading(false));
    }, 180);
    return () => clearTimeout(handle);
  }, [q, includeArchived, open]);

  const results: Hit[] = useMemo(() => {
    const toHit = (id: string): Hit | null => {
      const p = pages[id];
      if (!p || p.deletedAt) return null;
      return { id, title: p.title || 'Untitled', icon: p.icon ?? null, path: breadcrumb(pages, p).map((c) => c.title), isDatabase: p.isDatabaseContainer, archived: !!p.archivedAt };
    };
    const query = q.trim().toLowerCase();
    if (!query) return recents.map((r) => toHit(r.pageId)).filter((h): h is Hit => !!h);
    const local = Object.values(pages)
      .filter((p) => !p.deletedAt && !p.workspaceTemplateId && (includeArchived || !p.archivedAt) && (p.title || 'untitled').toLowerCase().includes(query))
      .sort((a, b) => Number(!(a.title || '').toLowerCase().startsWith(query)) - Number(!(b.title || '').toLowerCase().startsWith(query)))
      .slice(0, 8)
      .map((p) => toHit(p.id))
      .filter((h): h is Hit => !!h);
    const seen = new Set(local.map((h) => h.id));
    return [...local, ...(remote || []).filter((h) => !seen.has(h.id))].slice(0, 20);
  }, [q, pages, recents, remote, includeArchived]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const go = (hit: Hit) => {
    onClose();
    router.push(pageHref(workspaceId, hit.id));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // ⌘↵ / Ctrl+↵: search with AI (natural-language query → database filter).
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && aiAvailable && q.trim().length >= 2) {
      e.preventDefault();
      setAiQuery(q.trim());
      return;
    }
    if (aiQuery !== null && e.key !== 'Escape') return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && results[active]) {
      e.preventDefault();
      go(results[active]);
    } else if (e.key === 'Escape') {
      onClose();
    }
  };

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/60 px-3 pt-[10vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Search pages" className="w-full max-w-xl overflow-hidden rounded-xl border border-line bg-surface shadow-popover">
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="h-4 w-4 shrink-0 text-fg-subtle" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search pages and databases…"
            aria-label="Search"
            role="combobox"
            aria-expanded
            aria-controls="ws-quickfind-list"
            aria-activedescendant={results[active] ? `qf-${results[active].id}` : undefined}
            className="h-12 min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-subtle sm:text-sm"
          />
          {loading && <Loader2 className="h-4 w-4 animate-spin text-fg-subtle" />}
          <button
            type="button"
            onClick={() => setIncludeArchived((v) => !v)}
            aria-pressed={includeArchived}
            title="Include archived pages"
            className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] ${includeArchived ? 'bg-accent-soft text-accent-fg' : 'text-fg-subtle hover:bg-surface-2'}`}
          >
            <Archive className="h-3.5 w-3.5" /> Archived
          </button>
        </div>
        {aiQuery !== null && <AiSearchPanel query={aiQuery} onBack={() => setAiQuery(null)} onClose={onClose} />}
        {aiQuery === null && aiAvailable && q.trim().length >= 2 && (
          <button
            type="button"
            onClick={() => setAiQuery(q.trim())}
            className="flex w-full items-center gap-2.5 border-b border-line px-4 py-2 text-left text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg"
          >
            <Sparkles className="h-4 w-4 shrink-0 text-accent" />
            <span className="min-w-0 flex-1 truncate">
              Search with AI: <span className="text-fg">“{q.trim()}”</span>
            </span>
            <span className="kbd">⌘↵</span>
          </button>
        )}
        <ul id="ws-quickfind-list" ref={listRef} role="listbox" className={`max-h-[55vh] overflow-y-auto p-1.5 ${aiQuery !== null ? 'hidden' : ''}`}>
          {!q.trim() && results.length > 0 && <li className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">Recent</li>}
          {results.map((hit, i) => (
            <li key={hit.id} id={`qf-${hit.id}`} role="option" aria-selected={i === active} data-index={i}>
              <button
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => go(hit)}
                className={`flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left ${i === active ? 'bg-surface-3' : ''}`}
              >
                <PageIcon icon={hit.icon} isDatabase={hit.isDatabase} className="mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm text-fg">{hit.title}</span>
                    {hit.archived && <span className="badge badge-neutral">Archived</span>}
                  </span>
                  {hit.path.length > 0 && <span className="block truncate text-[12px] text-fg-subtle">{hit.path.join(' / ')}</span>}
                  {hit.snippet && <span className="mt-0.5 line-clamp-2 block text-[12px] text-fg-muted">{hit.snippet}</span>}
                </span>
                {i === active && <CornerDownLeft className="mt-1 h-3.5 w-3.5 shrink-0 text-fg-subtle" />}
              </button>
            </li>
          ))}
          {results.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-fg-muted">
              {q.trim() ? (loading ? 'Searching…' : 'No pages match your search.') : 'Pages you open will show up here.'}
            </li>
          )}
        </ul>
        <div className="flex items-center gap-4 border-t border-line px-4 py-2 text-[11px] text-fg-subtle">
          <span><span className="kbd">↑</span> <span className="kbd">↓</span> to navigate</span>
          <span><span className="kbd">↵</span> to open</span>
          <span><span className="kbd">esc</span> to close</span>
        </div>
      </div>
    </div>,
    document.body
  );
}
