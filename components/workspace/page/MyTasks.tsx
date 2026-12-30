'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ListTodo, Loader2, RefreshCw } from 'lucide-react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { wsApi } from '@/lib/workspace/client/api';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { pageHref } from '@/lib/workspace/client/tree';
import { DEFAULT_TIMEZONE } from '@/lib/workspace/shared/config';
import { formatDateForDisplay } from '@/lib/workspace/shared/query';
import { taskBucket, type MyTask, type TaskBucket } from '@/lib/workspace/shared/workItems';

const GROUPS: { key: TaskBucket; label: string; tone: string }[] = [
  { key: 'overdue', label: 'Overdue', tone: 'text-rose-300' },
  { key: 'today', label: 'Today', tone: 'text-accent-fg' },
  { key: 'week', label: 'Next 7 days', tone: 'text-fg-muted' },
  { key: 'later', label: 'Later', tone: 'text-fg-muted' },
  { key: 'none', label: 'No due date', tone: 'text-fg-subtle' },
];

/** Open rows where a person property includes me, grouped by due date. */
export function MyTasks() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const tz = workspace?.settings?.timezone || DEFAULT_TIMEZONE;
  const [tasks, setTasks] = useState<MyTask[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await wsApi.myTasks();
      setTasks(res.tasks);
      setTruncated(res.truncated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your tasks.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const grouped = useMemo(() => {
    const now = Date.now();
    const map = new Map<TaskBucket, MyTask[]>();
    for (const t of tasks ?? []) {
      const b = taskBucket(t.dueAt, now, tz);
      map.set(b, [...(map.get(b) ?? []), t]);
    }
    for (const list of map.values()) list.sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || b.lastEditedAt.localeCompare(a.lastEditedAt));
    return map;
  }, [tasks, tz]);

  if (!workspace) return null;

  return (
    <section className="mt-10" aria-labelledby="my-tasks-heading">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="my-tasks-heading" className="flex items-center gap-2 text-[12px] font-medium uppercase tracking-wider text-fg-subtle">
          <ListTodo className="h-3.5 w-3.5" /> My tasks
        </h2>
        <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-ghost btn-sm" aria-label="Refresh my tasks">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>
      {error ? (
        <div className="alert-error text-sm">{error}</div>
      ) : tasks === null ? (
        <div className="card space-y-2 p-4" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-5 animate-pulse rounded bg-surface-2" />
          ))}
        </div>
      ) : tasks.length === 0 ? (
        <div className="card flex items-center gap-3 p-4 text-sm text-fg-muted">
          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
          Nothing assigned to you. Rows where a person property includes you show up here.
        </div>
      ) : (
        <div className="card divide-y divide-line">
          {GROUPS.filter((g) => grouped.get(g.key)?.length).map((g) => (
            <div key={g.key} className="p-3">
              <p className={`mb-1 px-2 text-[12px] font-semibold ${g.tone}`}>
                {g.label} <span className="font-normal text-fg-subtle">{grouped.get(g.key)!.length}</span>
              </p>
              <ul>
                {grouped.get(g.key)!.map((t) => (
                  <li key={t.id}>
                    <Link href={pageHref(workspace.id, t.id)} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-2">
                      <PageIcon icon={t.icon} size={15} />
                      <span className="min-w-0 flex-1 truncate text-fg">{t.title || 'Untitled'}</span>
                      <span className="hidden max-w-[180px] truncate text-[12px] text-fg-subtle sm:inline">{t.databaseTitle}</span>
                      {t.dueAt && <span className={`shrink-0 text-[12px] ${g.key === 'overdue' ? 'text-rose-300' : 'text-fg-muted'}`}>{formatDateForDisplay(t.dueAt, tz, false)}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {truncated && <p className="p-3 text-[12px] text-fg-subtle">Showing your first 300 open tasks.</p>}
        </div>
      )}
    </section>
  );
}
