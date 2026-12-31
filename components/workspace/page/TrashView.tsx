'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Loader2, RotateCcw, Search, Trash2 } from 'lucide-react';
import { ArchivedList } from './ArchivedList';
import { PageIcon } from '@/components/workspace/PageIcon';
import { wsApi } from '@/lib/workspace/client/api';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';
import { APP_NAME, TRASH_RETENTION_DAYS } from '@/lib/workspace/shared/config';

type Item = Awaited<ReturnType<typeof wsApi.trash>>['items'][number];

function daysLeft(deletedAt: string): number {
  const elapsed = (Date.now() - new Date(deletedAt).getTime()) / 86_400_000;
  return Math.max(0, Math.ceil(TRASH_RETENTION_DAYS - elapsed));
}

/** Trash: restore or permanently delete pages and rows. Items purge after TRASH_RETENTION_DAYS. */
export function TrashView() {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  // Phase 4: the Trash page also lists archived pages (?tab=archived opens that tab).
  const [tab, setTab] = useState<'trash' | 'archived'>('trash');
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('tab') === 'archived') setTab('archived');
  }, []);

  const load = useCallback(() => {
    wsApi
      .trash()
      .then((r) => {
        setItems(r.items);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load the trash.'));
  }, []);

  useEffect(() => {
    document.title = `Trash · ${APP_NAME}`;
    load();
  }, [load]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (items || []).filter((i) => !s || (i.title || 'untitled').toLowerCase().includes(s) || i.path.join(' ').toLowerCase().includes(s));
  }, [items, q]);

  const act = async (item: Item, action: 'restore' | 'purge') => {
    if (action === 'purge' && !window.confirm(`Delete “${item.title || 'Untitled'}” forever? This also deletes its sub-pages and can’t be undone.`)) return;
    setBusy(item.id);
    try {
      await wsApi.pageAction(item.id, { action });
      setItems((list) => (list || []).filter((i) => i.id !== item.id));
      toast.success(action === 'restore' ? 'Restored.' : 'Deleted forever.');
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-8">
      <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-fg">
        <Trash2 className="h-5 w-5 text-fg-muted" /> Trash
      </h1>
      <p className="mt-1 text-sm text-fg-muted">
        {tab === 'trash'
          ? `Pages and rows in the trash are deleted forever after ${TRASH_RETENTION_DAYS} days.`
          : 'Archived pages are hidden from the sidebar and search but stay readable by link.'}
      </p>

      <div role="tablist" aria-label="Trash and archive" className="mt-5 flex gap-1 border-b border-line">
        {(['trash', 'archived'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${tab === t ? 'border-accent text-fg' : 'border-transparent text-fg-muted hover:text-fg'}`}
            onClick={() => setTab(t)}
          >
            {t === 'trash' ? 'Trash' : 'Archived'}
          </button>
        ))}
      </div>

      <div className="relative mt-4">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tab === 'trash' ? 'Search the trash' : 'Search archived pages'}
          aria-label={tab === 'trash' ? 'Search the trash' : 'Search archived pages'}
          className="input pl-9"
        />
      </div>

      {tab === 'archived' ? (
        <ArchivedList query={q} />
      ) : (
        <>

      {error && <div className="alert alert-error mt-4">{error}</div>}
      {!items && !error && (
        <div className="flex justify-center py-12 text-fg-subtle">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      )}
      {items && shown.length === 0 && <p className="py-12 text-center text-sm text-fg-subtle">{items.length ? 'Nothing matches.' : 'The trash is empty.'}</p>}

      <ul className="mt-4 divide-y divide-line rounded-lg border border-line empty:hidden">
        {shown.map((item) => (
          <li key={item.id} className="flex items-center gap-3 px-3 py-2.5">
            <PageIcon icon={item.icon} size={18} isDatabase={item.isDatabaseContainer} />
            <Link href={pageHref(workspaceId, item.id)} className="min-w-0 flex-1">
              <span className="block truncate text-sm text-fg hover:underline">{item.title || 'Untitled'}</span>
              <span className="block truncate text-[12px] text-fg-subtle">
                {item.path.length ? `${item.path.join(' / ')} · ` : ''}
                {item.databaseId ? 'Database row · ' : ''}
                {daysLeft(item.deletedAt)} days left
              </span>
            </Link>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy === item.id} onClick={() => void act(item, 'restore')}>
              {busy === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} Restore
            </button>
            {item.canPurge && (
              <button type="button" aria-label={`Delete ${item.title || 'Untitled'} forever`} className="btn btn-ghost btn-icon btn-sm text-rose-300" disabled={busy === item.id} onClick={() => void act(item, 'purge')}>
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
        </>
      )}
    </div>
  );
}
