'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Calendar, Check, FilePlus2, Loader2, PenLine, Rows3, Undo2, X } from 'lucide-react';
import { aiChatApi, type AgentAction, type AgentPreview, type PreviewBlock } from '@/lib/workspace/client/aiPanel';
import { aiErrorMessage } from '@/lib/workspace/client/aiApi';
import { toast } from '@/lib/workspace/client/toast';
import { useWorkspaceStore } from '@/lib/workspace/client/store';

/**
 * A workspace-agent proposal: the diff preview, and the explicit Confirm / Cancel (and, once
 * executed, Undo) buttons. Nothing is written until the user presses Confirm.
 */

const STATUS_LABEL: Record<AgentAction['status'], string> = {
  pending: 'Needs your confirmation',
  executing: 'Applying…',
  executed: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  expired: 'Expired',
  undoing: 'Undoing…',
  undone: 'Undone',
};

const STATUS_BADGE: Record<AgentAction['status'], string> = {
  pending: 'badge-amber',
  executing: 'badge-blue',
  executed: 'badge-green',
  failed: 'badge-red',
  cancelled: 'badge-neutral',
  expired: 'badge-neutral',
  undoing: 'badge-blue',
  undone: 'badge-neutral',
};

function BlockLines({ blocks, tone }: { blocks: PreviewBlock[]; tone?: 'add' | 'remove' }) {
  if (!blocks.length) return <p className="text-xs text-fg-subtle">(empty)</p>;
  const cls = tone === 'add' ? 'border-emerald-500/40 bg-emerald-500/5' : tone === 'remove' ? 'border-rose-500/40 bg-rose-500/5 line-through decoration-rose-400/60' : 'border-line';
  return (
    <ul className={`max-h-48 space-y-0.5 overflow-y-auto border-l-2 pl-2 text-xs ${cls}`}>
      {blocks.map((b, i) => (
        <li key={i} className={b.type.startsWith('heading') ? 'font-semibold text-fg' : 'text-fg-muted'}>
          {b.type === 'bullet' || b.type === 'numbered' ? '• ' : b.type === 'todo' ? '☐ ' : b.type === 'divider' ? '──────' : ''}
          {b.text}
        </li>
      ))}
    </ul>
  );
}

function Preview({ preview }: { preview: AgentPreview }) {
  switch (preview.kind) {
    case 'page':
      return (
        <div className="space-y-1.5">
          <p className="text-xs text-fg-subtle">
            New page in <span className="text-fg-muted">{preview.parentLabel}</span>
          </p>
          <p className="text-sm font-medium text-fg">{preview.title}</p>
          {preview.blocks.length > 0 && <BlockLines blocks={preview.blocks} tone="add" />}
        </div>
      );
    case 'blocks':
      return (
        <div className="space-y-1.5">
          <p className="text-xs text-fg-subtle">
            {preview.mode === 'replace' ? 'Replace all content of' : 'Append to'} <span className="text-fg-muted">{preview.pageTitle}</span>
          </p>
          {preview.mode === 'replace' && <BlockLines blocks={preview.before} tone="remove" />}
          <BlockLines blocks={preview.after} tone="add" />
        </div>
      );
    case 'rows':
      return (
        <div className="space-y-1">
          <p className="text-xs text-fg-subtle">
            New rows in <span className="text-fg-muted">{preview.databaseTitle}</span>
          </p>
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {preview.rows.map((r, i) => (
              <li key={i} className="rounded-md border border-emerald-500/30 bg-emerald-500/5 px-2 py-1 text-xs">
                <p className="font-medium text-fg">{r.title || 'Untitled'}</p>
                {r.fields.map((f) => (
                  <p key={f.name} className="text-fg-muted">
                    {f.name}: {f.value || '—'}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </div>
      );
    case 'properties':
      return (
        <div className="space-y-1">
          <p className="text-xs text-fg-subtle">
            Changes in <span className="text-fg-muted">{preview.databaseTitle}</span>
          </p>
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {preview.rows.map((r) => (
              <li key={r.rowId} className="rounded-md border border-line px-2 py-1 text-xs">
                <p className="font-medium text-fg">{r.title}</p>
                {r.fields.map((f) => (
                  <p key={f.name} className="text-fg-muted">
                    {f.name}: <span className="text-rose-300 line-through">{f.before || 'empty'}</span> → <span className="text-emerald-300">{f.after || 'empty'}</span>
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </div>
      );
    case 'event':
      return (
        <div className="space-y-0.5 text-xs text-fg-muted">
          <p className="text-sm font-medium text-fg">{preview.title}</p>
          <p>
            {preview.start}
            {preview.end ? ` → ${preview.end}` : ''} · {preview.calendarId === 'primary' ? 'Your calendar' : preview.calendarId}
          </p>
          {preview.attendees.length > 0 && <p>Guests: {preview.attendees.join(', ')}</p>}
          {preview.description && <p className="line-clamp-3">{preview.description}</p>}
        </div>
      );
  }
}

const ICON = { page: FilePlus2, blocks: PenLine, rows: Rows3, properties: Rows3, event: Calendar } as const;

export function AgentActionCard({ action, onChange }: { action: AgentAction; onChange: (a: AgentAction) => void }) {
  const [busy, setBusy] = useState<null | 'confirm' | 'cancel' | 'undo'>(null);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const Icon = ICON[action.preview.kind];
  const run = async (op: 'confirm' | 'cancel' | 'undo') => {
    setBusy(op);
    try {
      const { action: next } = await aiChatApi.action(action.id, op);
      onChange(next);
      if (op === 'confirm') toast.success('Done. You can undo it from here.');
      if (op === 'undo') toast.success('Undone.');
    } catch (err) {
      toast.error(aiErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const link = typeof action.result?.url === 'string' ? action.result.url : null;
  const eventLink = typeof action.result?.htmlLink === 'string' ? action.result.htmlLink : null;
  return (
    <div className="card space-y-2 p-3" aria-label={`Proposed change: ${action.summary}`}>
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-accent-fg" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm text-fg">{action.summary}</p>
        <span className={`badge ${STATUS_BADGE[action.status]} shrink-0`}>{STATUS_LABEL[action.status]}</span>
      </div>
      <Preview preview={action.preview} />
      {action.error && <p className="alert alert-error text-xs">{action.error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {action.status === 'pending' && (
          <>
            <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => void run('confirm')}>
              {busy === 'confirm' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Confirm
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void run('cancel')}>
              <X className="h-3.5 w-3.5" /> Cancel
            </button>
          </>
        )}
        {action.undoable && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void run('undo')}>
            {busy === 'undo' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />} Undo
          </button>
        )}
        {link && action.status === 'executed' && workspaceId && (
          <Link href={link} className="text-xs text-accent-fg underline-offset-2 hover:underline">
            Open page
          </Link>
        )}
        {eventLink && action.status === 'executed' && (
          <a href={eventLink} target="_blank" rel="noopener noreferrer" className="text-xs text-accent-fg underline-offset-2 hover:underline">
            Open in Google Calendar
          </a>
        )}
      </div>
    </div>
  );
}
