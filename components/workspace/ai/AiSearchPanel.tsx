'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ExternalLink, Loader2, Sparkles } from 'lucide-react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { useDatabaseData } from '@/components/workspace/database/useDatabaseData';
import { aiErrorMessage } from '@/lib/workspace/client/aiApi';
import { aiGenerateApi, type SmartSearchHit } from '@/lib/workspace/client/aiGenerateApi';
import { refreshAiStatus } from '@/lib/workspace/client/aiStatus';
import { useAiTempFilterStore } from '@/lib/workspace/client/aiTempFilter';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { pageHref } from '@/lib/workspace/client/tree';
import { runQuery, valueToText } from '@/lib/workspace/shared/query';

/**
 * "Search with AI" inside quick find (notionprd.md §9.2.7). The server turns the question into
 * a filter for one database; the rows are then read and filtered here with the normal query
 * engine and the viewer's own access, so AI never sees or returns row content.
 */
export function AiSearchPanel({ query, onBack, onClose }: { query: string; onBack: () => void; onClose: () => void }) {
  const [hit, setHit] = useState<SmartSearchHit | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setHit(null);
    setMessage(null);
    aiGenerateApi
      .search(query)
      .then((res) => {
        if (!alive) return;
        setHit(res.result);
        if (!res.result) setMessage(res.message || 'Nothing found.');
      })
      .catch((err) => {
        if (!alive) return;
        setMessage(aiErrorMessage(err));
        void refreshAiStatus();
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [query]);

  return (
    <div className="max-h-[60vh] overflow-y-auto p-3">
      <div className="flex items-center gap-2">
        <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Back to search" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
        </button>
        <Sparkles className="h-4 w-4 text-accent" />
        <p className="min-w-0 flex-1 truncate text-sm text-fg">{query}</p>
      </div>
      {loading && (
        <p className="flex items-center gap-2 px-2 py-6 text-sm text-fg-muted" aria-live="polite">
          <Loader2 className="h-4 w-4 animate-spin" /> Working out the filter…
        </p>
      )}
      {!loading && message && <p className="px-2 py-6 text-sm text-fg-muted">{message}</p>}
      {!loading && hit && <AiSearchResults hit={hit} query={query} onClose={onClose} />}
    </div>
  );
}

function AiSearchResults({ hit, query, onClose }: { hit: SmartSearchHit; query: string; onClose: () => void }) {
  const router = useRouter();
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const setTemp = useAiTempFilterStore((s) => s.set);
  const { database, rows, querySchema, ctx, loading, error } = useDatabaseData(hit.databaseId);

  const matches = useMemo(
    () => (database ? runQuery({ rows, schema: querySchema, filter: hit.filter, sorts: hit.sorts, ctx }) : []),
    [database, rows, querySchema, hit.filter, hit.sorts, ctx]
  );
  // Up to two non-title properties used by the filter, shown next to each row.
  const shownProps = useMemo(() => {
    const ids = new Set<string>();
    for (const c of hit.filter.children) if (c.kind === 'condition') ids.add(c.propertyId);
    for (const s of hit.sorts) ids.add(s.propertyId);
    return [...ids].map((id) => querySchema[id]).filter((p) => p && p.type !== 'title').slice(0, 2);
  }, [hit, querySchema]);

  const openDatabase = () => {
    setTemp(hit.databaseId, { query, summary: hit.summary, filter: hit.filter, sorts: hit.sorts });
    onClose();
    if (hit.containerPageId) router.push(pageHref(workspaceId, hit.containerPageId));
  };

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2 px-2">
        <p className="min-w-0 flex-1 text-[13px] text-fg-muted">
          {hit.summary || 'Filtered'} in <span className="font-medium text-fg">{hit.title}</span>
          {!loading && !error && <> · {matches.length} result{matches.length === 1 ? '' : 's'}</>}
        </p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={openDatabase} disabled={!hit.containerPageId}>
          Open with this filter <ExternalLink className="h-3.5 w-3.5" />
        </button>
      </div>
      {loading && <Loader2 className="mx-auto my-6 h-4 w-4 animate-spin text-fg-subtle" />}
      {error && <p className="alert alert-error mt-3 text-[13px]">{error}</p>}
      {!loading && !error && matches.length === 0 && <p className="px-2 py-6 text-center text-sm text-fg-muted">No rows match.</p>}
      <ul className="mt-2" role="listbox" aria-label="AI search results">
        {matches.slice(0, 12).map((row) => (
          <li key={row.id} role="option" aria-selected={false}>
            <button
              type="button"
              onClick={() => {
                onClose();
                router.push(pageHref(workspaceId, row.id));
              }}
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-surface-3"
            >
              <PageIcon icon={null} isDatabase={false} />
              <span className="min-w-0 flex-1 truncate text-sm text-fg">{row.title || 'Untitled'}</span>
              {shownProps.map((p) => (
                <span key={p.id} className="max-w-[30%] truncate text-[12px] text-fg-subtle">
                  {valueToText(row.properties[p.id], p, ctx) || '—'}
                </span>
              ))}
            </button>
          </li>
        ))}
      </ul>
      {matches.length > 12 && (
        <button type="button" className="btn btn-ghost btn-sm mt-1 w-full" onClick={openDatabase}>
          See all {matches.length} in the database
        </button>
      )}
    </div>
  );
}
