'use client';

import React, { useState } from 'react';
import { Plus, Zap } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { automationsApi, useAutomations } from '@/lib/workspace/client/automationsApi';
import { toast } from '@/lib/workspace/client/toast';
import type { Automation, Database, Page } from '@/lib/workspace/shared/types';
import { AutomationBuilder } from './AutomationBuilder';
import { RunHistory } from './RunHistory';
import { Toggle } from './Toggle';
import { describeActions, describeTrigger, relativeTime } from './labels';

/**
 * Database toolbar button + panel: the database's automations (enable toggle, last run),
 * the builder, and run history with Retry.
 */
export function AutomationsButton({ database, container, editable }: { database: Database; container: Page; editable: boolean }) {
  const [open, setOpen] = useState(false);
  const automations = useAutomations(database.id, container.id);
  const failing = automations.data.filter((a) => a.enabled && a.lastError).length;
  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)} title="Automations">
        <Zap className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Automations</span>
        {failing > 0 && (
          <span className="badge badge-red" title={`${failing} automation${failing === 1 ? '' : 's'} failed on their last run`}>
            {failing}
          </span>
        )}
      </button>
      {open && <AutomationsPanel database={database} container={container} editable={editable} automations={automations.data} loading={automations.loading} error={automations.error} onClose={() => setOpen(false)} />}
    </>
  );
}

function AutomationsPanel({
  database,
  container,
  editable,
  automations,
  loading,
  error,
  onClose,
}: {
  database: Database;
  container: Page;
  editable: boolean;
  automations: Automation[];
  loading: boolean;
  error: string | null;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'list' | 'history'>('list');
  const [editing, setEditing] = useState<Automation | 'new' | null>(null);

  const toggle = async (a: Automation, enabled: boolean) => {
    try {
      await automationsApi.action(a.id, { action: 'setEnabled', enabled });
    } catch (err) {
      toast.error(err, 'Could not update the automation.');
    }
  };

  return (
    <Modal isOpen onClose={onClose} title="Automations" description={database.title || 'Untitled database'} size="lg">
      {editing ? (
        <AutomationBuilder
          key={editing === 'new' ? 'new' : editing.id}
          database={database}
          container={container}
          automation={editing === 'new' ? null : editing}
          editable={editable}
          onClose={() => setEditing(null)}
        />
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <div className="segmented">
              <button type="button" aria-pressed={tab === 'list'} onClick={() => setTab('list')}>
                Automations
              </button>
              <button type="button" aria-pressed={tab === 'history'} onClick={() => setTab('history')}>
                Run history
              </button>
            </div>
            {editable && tab === 'list' && (
              <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => setEditing('new')}>
                <Plus className="h-3.5 w-3.5" /> New automation
              </button>
            )}
          </div>

          {tab === 'history' ? (
            <RunHistory database={database} container={container} automations={automations} editable={editable} />
          ) : (
            <>
              {error && <div className="alert alert-error">{error}</div>}
              {!loading && !automations.length && (
                <div className="rounded-lg border border-dashed border-line px-4 py-8 text-center">
                  <Zap className="mx-auto h-5 w-5 text-fg-subtle" />
                  <p className="mt-2 text-sm text-fg">No automations yet</p>
                  <p className="mt-1 text-[13px] text-fg-muted">Set properties, add pages, notify people or call webhooks when something happens in this database.</p>
                </div>
              )}
              <ul className="divide-y divide-line rounded-lg border border-line">
                {automations.map((a) => (
                  <li key={a.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setEditing(a)}
                      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setEditing(a)}
                      className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-2"
                    >
                      <Zap className={`h-4 w-4 shrink-0 ${a.enabled ? 'text-accent-fg' : 'text-fg-subtle'}`} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-fg">{a.name || 'Untitled automation'}</p>
                        <p className="truncate text-[12px] text-fg-muted">
                          {describeTrigger(a.trigger, database)} → {describeActions(a.actions)}
                        </p>
                      </div>
                      <div className="hidden shrink-0 text-right text-[12px] sm:block">
                        {a.lastError ? (
                          <span className="badge badge-red" title={a.lastError}>
                            Failed {relativeTime(a.lastRunAt)}
                          </span>
                        ) : a.lastRunAt ? (
                          <span className="badge badge-green">Ran {relativeTime(a.lastRunAt)}</span>
                        ) : (
                          <span className="text-fg-subtle">Not run yet</span>
                        )}
                        {a.runCount > 0 && <p className="mt-0.5 text-fg-subtle">{a.runCount} run{a.runCount === 1 ? '' : 's'}</p>}
                      </div>
                      <Toggle checked={a.enabled} disabled={!editable} onChange={(on) => toggle(a, on)} label={a.enabled ? 'Turn off' : 'Turn on'} />
                    </div>
                  </li>
                ))}
              </ul>
              {!editable && automations.length > 0 && <p className="hint">You need edit access to this database to change its automations.</p>}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
