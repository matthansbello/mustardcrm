'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import { automationsApi, useAutomationRuns } from '@/lib/workspace/client/automationsApi';
import { toast } from '@/lib/workspace/client/toast';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { pageHref } from '@/lib/workspace/client/tree';
import type { Automation, AutomationRun, Database, Page } from '@/lib/workspace/shared/types';
import { TRIGGER_LABEL, relativeTime } from './labels';

const STATUS_BADGE: Record<AutomationRun['status'], string> = {
  success: 'badge badge-green',
  failed: 'badge badge-red',
  skipped: 'badge badge-neutral',
};

/** Recent runs of a database's automations, with failure details and Retry. */
export function RunHistory({
  database,
  container,
  automations,
  editable,
  onlyAutomationId,
}: {
  database: Database;
  container: Page;
  automations: Automation[];
  editable: boolean;
  onlyAutomationId?: string | null;
}) {
  const runs = useAutomationRuns(database.id, container.id, 100);
  const [filter, setFilter] = useState<'all' | 'failed'>('all');
  const names = new Map(automations.map((a) => [a.id, a.name]));
  const list = runs.data.filter((r) => (!onlyAutomationId || r.automationId === onlyAutomationId) && (filter === 'all' || r.status === 'failed'));

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="segmented">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            All runs
          </button>
          <button type="button" aria-pressed={filter === 'failed'} onClick={() => setFilter('failed')}>
            Failures
          </button>
        </div>
        <span className="ml-auto text-[12px] text-fg-subtle">Kept for 30 days</span>
      </div>
      {runs.error && <div className="alert alert-error">{runs.error}</div>}
      {!runs.loading && !list.length && <p className="py-6 text-center text-[13px] text-fg-subtle">{filter === 'failed' ? 'No failed runs.' : 'No runs yet.'}</p>}
      <ul className="divide-y divide-line rounded-lg border border-line">
        {list.map((run) => (
          <RunRow key={run.id} run={run} name={names.get(run.automationId) || 'Deleted automation'} editable={editable && names.has(run.automationId)} />
        ))}
      </ul>
    </div>
  );
}

function RunRow({ run, name, editable }: { run: AutomationRun; name: string; editable: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const retry = async () => {
    setBusy(true);
    try {
      const { run: next } = await automationsApi.retry(run.id);
      if (next?.status === 'success') toast.success('Retried successfully.');
      else if (next?.status === 'failed') toast.error(next.error || 'The retry failed.');
      else toast.show('Nothing to do: the row no longer matches the conditions.');
    } catch (err) {
      toast.error(err, 'Could not retry this run.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="px-3 py-2 text-[13px]">
      <div className="flex items-center gap-2">
        <button type="button" aria-label={open ? 'Hide details' : 'Show details'} onClick={() => setOpen(!open)} className="text-fg-subtle hover:text-fg">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
        <span className={STATUS_BADGE[run.status]}>{run.status === 'success' ? 'Success' : run.status === 'failed' ? 'Failed' : 'Skipped'}</span>
        <span className="min-w-0 flex-1 truncate text-fg">{name}</span>
        {run.retryOf && <span className="badge badge-neutral">Retry</span>}
        <span className="shrink-0 text-[12px] text-fg-subtle" title={new Date(run.startedAt).toLocaleString()}>
          {relativeTime(run.startedAt)}
        </span>
        {run.status === 'failed' && editable && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={retry} disabled={busy}>
            <RotateCcw className="h-3.5 w-3.5" /> {busy ? 'Retrying…' : 'Retry'}
          </button>
        )}
      </div>
      {run.error && !open && <p className="mt-0.5 truncate pl-6 text-[12px] text-rose-300">{run.error}</p>}
      {open && (
        <dl className="mt-2 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 pl-6 text-[12px]">
          <dt className="text-fg-subtle">Trigger</dt>
          <dd className="text-fg-muted">{TRIGGER_LABEL[run.triggerType] || run.triggerType}</dd>
          {run.pageId && (
            <>
              <dt className="text-fg-subtle">Page</dt>
              <dd>
                <Link href={pageHref(workspaceId, run.pageId)} className="text-accent-fg hover:underline">
                  Open page
                </Link>
              </dd>
            </>
          )}
          <dt className="text-fg-subtle">Started</dt>
          <dd className="text-fg-muted">{new Date(run.startedAt).toLocaleString()}</dd>
          {run.finishedAt && (
            <>
              <dt className="text-fg-subtle">Took</dt>
              <dd className="text-fg-muted">{Math.max(0, new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime())} ms</dd>
            </>
          )}
          <dt className="text-fg-subtle">Chain depth</dt>
          <dd className="text-fg-muted">{run.depth}</dd>
          {run.error && (
            <>
              <dt className="text-fg-subtle">Error</dt>
              <dd className="whitespace-pre-wrap text-rose-300">{run.error}</dd>
            </>
          )}
        </dl>
      )}
    </li>
  );
}
