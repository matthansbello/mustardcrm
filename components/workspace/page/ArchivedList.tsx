'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArchiveRestore, Loader2 } from 'lucide-react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { wsApi } from '@/lib/workspace/client/api';
import { importExportApi, type ArchivedItem } from '@/lib/workspace/client/importExportApi';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';

function archivedOn(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * Archived pages and rows (Phase 4): hidden from the sidebar and search but still readable by
 * link. Anyone with edit access can unarchive from here (or from the page's banner).
 */
export function ArchivedList({ query }: { query: string }) {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const [items, setItems] = useState<ArchivedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    importExportApi
      .archived()
      .then((r) => {
        setItems(r.items);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load archived pages.'));
  }, []);

  useEffect(() => load(), [load]);

  const shown = useMemo(() => {
    const s = query.trim().toLowerCase();
    return (items || []).filter((i) => !s || (i.title || 'untitled').toLowerCase().includes(s) || i.path.join(' ').toLowerCase().includes(s));
  }, [items, query]);

  const unarchive = async (item: ArchivedItem) => {
    setBusy(item.id);
    try {
      await wsApi.pageAction(item.id, { action: 'unarchive' });
      setItems((list) => (list || []).filter((i) => i.id !== item.id));
      toast.success('Unarchived.');
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {error && <div className="alert alert-error mt-4">{error}</div>}
      {!items && !error && (
        <div className="flex justify-center py-12 text-fg-subtle">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      )}
      {items && shown.length === 0 && <p className="py-12 text-center text-sm text-fg-subtle">{items.length ? 'Nothing matches.' : 'No archived pages.'}</p>}

      <ul className="mt-4 divide-y divide-line rounded-lg border border-line empty:hidden">
        {shown.map((item) => (
          <li key={item.id} className="flex items-center gap-3 px-3 py-2.5">
            <PageIcon icon={item.icon} size={18} isDatabase={item.isDatabaseContainer} />
            <Link href={pageHref(workspaceId, item.id)} className="min-w-0 flex-1">
              <span className="block truncate text-sm text-fg hover:underline">{item.title || 'Untitled'}</span>
              <span className="block truncate text-[12px] text-fg-subtle">
                {item.path.length ? `${item.path.join(' / ')} · ` : ''}
                {item.databaseId ? 'Database row · ' : ''}
                Archived {archivedOn(item.archivedAt)}
              </span>
            </Link>
            {item.canUnarchive && (
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy === item.id} onClick={() => void unarchive(item)}>
                {busy === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArchiveRestore className="h-3.5 w-3.5" />} Unarchive
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
