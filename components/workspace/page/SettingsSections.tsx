'use client';

import React, { useState } from 'react';
import { Bell, ScrollText } from 'lucide-react';
import { wsApi } from '@/lib/workspace/client/api';
import { useAuditLog } from '@/lib/workspace/client/collabHooks';
import { dateTime } from '@/lib/workspace/client/format';
import { selectMemberName, useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { DEFAULT_NOTIFICATION_PREFS, type AuditAction, type NotificationPrefs, type NotificationType } from '@/lib/workspace/shared/types';

const MUTABLE: { type: NotificationType; label: string }[] = [
  { type: 'mention', label: 'Mentions' },
  { type: 'reply', label: 'Replies to my threads' },
  { type: 'comment', label: 'Comments on pages I created' },
  { type: 'assigned', label: 'Assignments' },
  { type: 'reminder', label: 'Reminders' },
  { type: 'share', label: 'Pages shared with me' },
  { type: 'automation', label: 'Automations' },
];

export function NotificationSettings() {
  const member = useWorkspaceStore((s) => s.member);
  const [prefs, setPrefs] = useState<NotificationPrefs>(member?.notificationPrefs || DEFAULT_NOTIFICATION_PREFS);
  const [saving, setSaving] = useState(false);

  const save = async (next: NotificationPrefs) => {
    const prev = prefs;
    setPrefs(next);
    setSaving(true);
    try {
      await wsApi.setPreferences(next);
    } catch (err) {
      setPrefs(prev);
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const Toggle = ({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) => (
    <label className="flex cursor-pointer items-start gap-3 py-2">
      <input type="checkbox" className="mt-1" checked={checked} disabled={saving} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm text-fg">{label}</span>
        {hint && <span className="block text-[12px] text-fg-subtle">{hint}</span>}
      </span>
    </label>
  );

  return (
    <section className="card mt-4 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
        <Bell className="h-4 w-4 text-fg-muted" /> My notifications
      </h2>
      <div className="mt-2 divide-y divide-line">
        <Toggle checked={prefs.emailImmediate} onChange={(v) => void save({ ...prefs, emailImmediate: v })} label="Email me right away" hint="For mentions, assignments and access requests." />
        <Toggle checked={prefs.emailDigest} onChange={(v) => void save({ ...prefs, emailDigest: v })} label="Hourly email digest" hint="Everything else that’s unread, at most once an hour." />
      </div>
      <h3 className="label mt-4">Show in my inbox</h3>
      <div className="grid gap-x-6 sm:grid-cols-2">
        {MUTABLE.map((m) => (
          <Toggle
            key={m.type}
            label={m.label}
            checked={!prefs.muted.includes(m.type)}
            onChange={(on) => void save({ ...prefs, muted: on ? prefs.muted.filter((t) => t !== m.type) : [...prefs.muted, m.type] })}
          />
        ))}
      </div>
    </section>
  );
}

const AUDIT_LABEL: Record<AuditAction, string> = {
  'page.shared': 'changed sharing on',
  'page.published': 'published to the web',
  'page.unpublished': 'unpublished',
  'page.trashed': 'moved to trash',
  'page.restored': 'restored',
  'page.purged': 'deleted forever',
  'page.exported': 'exported',
  'page.moved': 'moved',
  'member.joined': 'joined the workspace',
  'member.role_changed': 'changed the role of',
  'member.suspended': 'suspended',
  'teamspace.created': 'created teamspace',
  'teamspace.updated': 'updated teamspace',
  'teamspace.member_added': 'added a member to',
  'teamspace.member_removed': 'removed a member from',
  'page.imported': 'imported',
  'page.archived': 'archived',
  'page.unarchived': 'unarchived',
  'template.saved': 'saved as a workspace template',
  'template.deleted': 'deleted the workspace template',
  'workspace.exported': 'exported the workspace',
  'page.ai_excluded': 'changed AI exclusion on',
  'workspace.ai_settings': 'changed AI settings',
  'ai.agent_action': 'confirmed an AI agent change on',
  'ai.agent_undo': 'undid an AI agent change on',
  'ai.index_rebuilt': 'rebuilt the AI search index',
};

export function AuditLog() {
  const members = useWorkspaceStore((s) => s.members);
  const [open, setOpen] = useState(false);
  const { entries, error } = useAuditLog(open);
  const [filter, setFilter] = useState('');
  const shown = entries.filter((e) => !filter || e.action.startsWith(filter));
  return (
    <section className="card mt-4 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
          <ScrollText className="h-4 w-4 text-fg-muted" /> Audit log
        </h2>
        <span className="badge badge-neutral">Admins only</span>
        {open ? (
          <select className="input ml-auto w-auto py-1 text-[13px]" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter audit log">
            <option value="">All events</option>
            <option value="page.">Pages</option>
            <option value="member.">Members</option>
            <option value="teamspace.">Teamspaces</option>
          </select>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm ml-auto" onClick={() => setOpen(true)}>
            Show
          </button>
        )}
      </div>
      <p className="hint mt-1">Sharing, publishing, exports, deletions and teamspace changes. The latest 200 events.</p>
      {open && (
        <>
          {error && <p className="alert alert-error mt-3">{error}</p>}
          <ul className="mt-3 max-h-96 divide-y divide-line overflow-y-auto">
            {shown.map((e) => (
              <li key={e.id} className="flex gap-3 py-2 text-[13px]">
                <span className="w-32 shrink-0 text-fg-subtle">{dateTime(e.at)}</span>
                <span className="min-w-0 text-fg-muted">
                  <span className="text-fg">{selectMemberName(members, e.actorId)}</span> {AUDIT_LABEL[e.action] || e.action}{' '}
                  {e.targetTitle && <span className="text-fg">{e.targetTitle}</span>}
                  {e.details && 'format' in e.details && <span> ({String(e.details.format)})</span>}
                </span>
              </li>
            ))}
            {!shown.length && !error && <li className="py-6 text-center text-fg-subtle">No events yet.</li>}
          </ul>
        </>
      )}
    </section>
  );
}
