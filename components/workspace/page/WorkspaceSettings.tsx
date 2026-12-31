'use client';

import React, { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { ChevronRight, ExternalLink, Plug, Search, Settings } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { AuditLog, NotificationSettings } from './SettingsSections';
import { WorkspaceExportSection } from './WorkspaceExportSection';
import { wsApi } from '@/lib/workspace/client/api';
import { toast } from '@/lib/workspace/client/toast';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { APP_NAME } from '@/lib/workspace/shared/config';
import { bySortKey } from '@/lib/workspace/shared/sortKey';
import type { WorkspaceRole } from '@/lib/workspace/shared/types';

/** Settings → AI (admins), code-split: only admins ever load it. */
const AiSettingsSection = dynamic(() => import('@/components/workspace/ai/AiSettingsSection').then((m) => m.AiSettingsSection), { ssr: false });

const ROLE_LABEL: Record<WorkspaceRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };
const ROLE_BADGE: Record<WorkspaceRole, string> = { owner: 'badge-blue', admin: 'badge-blue', member: 'badge-neutral', guest: 'badge-amber' };

/**
 * Workspace settings (Phase 1, read-only): membership mirrors the Mustard CRM team, so people
 * and roles are managed in the CRM's Team page (docs/crm-integration.md).
 */
export function WorkspaceSettings() {
  const { workspace, members, teamspaces, member } = useWorkspaceStore();
  const [q, setQ] = useState('');

  useEffect(() => {
    document.title = `Settings · ${APP_NAME}`;
  }, []);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const order: Record<string, number> = { owner: 0, admin: 1, member: 2, guest: 3 };
    return members
      .filter((m) => !s || `${m.displayName} ${m.email}`.toLowerCase().includes(s))
      .sort((a, b) => order[a.role] - order[b.role] || (a.displayName || a.email).localeCompare(b.displayName || b.email));
  }, [members, q]);

  if (!workspace) return null;
  const isAdmin = member?.role === 'owner' || member?.role === 'admin';

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-8">
      <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-fg">
        <Settings className="h-5 w-5 text-fg-muted" /> Settings & members
      </h1>

      <section className="card mt-6 p-5">
        <h2 className="text-sm font-semibold text-fg">Workspace</h2>
        <dl className="mt-3 grid grid-cols-[140px_1fr] gap-y-2 text-sm">
          <dt className="text-fg-muted">Name</dt>
          <dd className="text-fg">{workspace.name}</dd>
          <dt className="text-fg-muted">Time zone</dt>
          <dd className="text-fg">{workspace.settings?.timezone || '—'}</dd>
          <dt className="text-fg-muted">Your role</dt>
          <dd className="text-fg">{member ? ROLE_LABEL[member.role] : '—'}</dd>
        </dl>
      </section>

      {member?.role !== 'guest' && (
        <Link href={`/w/${workspace.id}/settings/integrations`} className="card mt-4 flex items-center gap-3 p-5 transition-colors hover:border-line-strong">
          <Plug className="h-5 w-5 text-fg-muted" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-fg">Integrations</span>
            <span className="block text-[13px] text-fg-muted">Google Calendar, Drive, Docs, Sheets, Gmail and Google Chat.</span>
          </span>
          <ChevronRight className="h-4 w-4 text-fg-subtle" />
        </Link>
      )}

      <NotificationSettings />

      <section className="card mt-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-semibold text-fg">Members · {members.filter((m) => m.status === 'active').length}</h2>
          {isAdmin && (
            <Link href="/team" className="btn btn-secondary btn-sm ml-auto">
              Manage in CRM Team <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
        <p className="hint mt-1">
          Everyone on the Mustard CRM team is a workspace member. CRM admins are workspace admins; deactivating someone in the CRM suspends them here straight away.
        </p>
        <div className="relative mt-4">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search members" aria-label="Search members" className="input pl-9" />
        </div>
        <ul className="mt-3 divide-y divide-line">
          {shown.map((m) => (
            <li key={m.uid} className="flex items-center gap-3 py-2.5">
              <Avatar name={m.displayName} email={m.email} src={m.photoURL || undefined} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-fg">{m.displayName || m.email}</p>
                <p className="truncate text-[12px] text-fg-subtle">{m.email}</p>
              </div>
              {m.status !== 'active' && <span className="badge badge-neutral capitalize">{m.status}</span>}
              <span className={`badge ${ROLE_BADGE[m.role]}`}>{ROLE_LABEL[m.role]}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="card mt-4 p-5">
        <h2 className="text-sm font-semibold text-fg">Teamspaces</h2>
        <ul className="mt-3 divide-y divide-line">
          {[...teamspaces].sort(bySortKey).map((t) => (
            <li key={t.id} className="flex items-center gap-3 py-2.5 text-sm">
              <span aria-hidden className="text-lg">{t.icon || '🏢'}</span>
              <div className="min-w-0 flex-1">
                <p className="text-fg">{t.name}</p>
                <p className="text-[12px] text-fg-subtle">
                  {t.visibility === 'open' ? 'Open to every member' : t.visibility === 'closed' ? 'Visible, join by invite' : 'Private'} · {t.memberIds.length || 'All'} members
                </p>
              </div>
            </li>
          ))}
        </ul>
        <Link href={`/w/${workspace.id}/teamspaces`} className="btn btn-secondary btn-sm mt-3">
          Browse & manage teamspaces
        </Link>
      </section>

      {isAdmin && <AiSettingsSection />}
      {isAdmin && <WorkspaceExportSection />}
      {isAdmin && <AuditLog />}
      {isAdmin && <RebuildTasks />}
    </div>
  );
}

/** Admins: fill My Tasks fields on rows created before Phase 3 (safe to run again). */
function RebuildTasks() {
  const [state, setState] = useState<{ running: boolean; processed: number; updated: number } | null>(null);
  const run = async () => {
    setState({ running: true, processed: 0, updated: 0 });
    let cursor: string | null = null;
    let processed = 0;
    let updated = 0;
    try {
      do {
        const res: { processed: number; updated: number; nextCursor: string | null } = await wsApi.backfillWorkItems(cursor);
        processed += res.processed;
        updated += res.updated;
        cursor = res.nextCursor;
        setState({ running: !!cursor, processed, updated });
      } while (cursor);
      toast.success(`My Tasks rebuilt: ${updated} row${updated === 1 ? '' : 's'} updated.`);
    } catch (err) {
      setState(null);
      toast.error(err, 'Could not rebuild My Tasks.');
    }
  };
  return (
    <section className="card mt-4 p-5">
      <h2 className="text-sm font-semibold text-fg">Maintenance</h2>
      <p className="mt-1 text-[13px] text-fg-muted">
        Rows edited before My Tasks existed only show up there after their next edit. Rebuild once to include them all.
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" className="btn btn-secondary btn-sm" disabled={state?.running} onClick={() => void run()}>
          Rebuild My Tasks
        </button>
        {state && (
          <span className="text-[12px] text-fg-subtle" aria-live="polite">
            {state.running ? 'Working… ' : 'Done. '}
            {state.processed} pages checked, {state.updated} updated
          </span>
        )}
      </div>
    </section>
  );
}
