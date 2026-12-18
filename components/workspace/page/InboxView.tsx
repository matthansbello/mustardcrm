'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Archive, ArchiveRestore, AtSign, Bell, CheckCheck, Circle, CircleDot, Inbox, MessageSquare, Share2, UserCheck, Zap } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { markAllRead, setNotificationArchived, setNotificationRead } from '@/lib/workspace/client/collabHooks';
import { relativeTime } from '@/lib/workspace/client/format';
import { selectMemberName, useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { APP_NAME } from '@/lib/workspace/shared/config';
import { describeNotification, notificationLink } from '@/lib/workspace/shared/notifications';
import type { NotificationType, WsNotification } from '@/lib/workspace/shared/types';

type Filter = 'all' | 'mentions' | 'comments' | 'assigned' | 'reminders' | 'archived';

const FILTERS: { id: Filter; label: string; types?: NotificationType[] }[] = [
  { id: 'all', label: 'All' },
  { id: 'mentions', label: 'Mentions', types: ['mention'] },
  { id: 'comments', label: 'Comments', types: ['comment', 'reply'] },
  { id: 'assigned', label: 'Assigned', types: ['assigned'] },
  { id: 'reminders', label: 'Reminders', types: ['reminder'] },
  { id: 'archived', label: 'Archived' },
];

const ICON: Record<NotificationType, typeof Bell> = {
  mention: AtSign,
  comment: MessageSquare,
  reply: MessageSquare,
  assigned: UserCheck,
  reminder: Bell,
  share: Share2,
  automation: Zap,
  ai_done: Zap,
  access_request: UserCheck,
};

export function InboxView() {
  const notifications = useWorkspaceStore((s) => s.notifications);
  const members = useWorkspaceStore((s) => s.members);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const [filter, setFilter] = useState<Filter>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);

  useEffect(() => {
    document.title = `Inbox · ${APP_NAME}`;
  }, []);

  const shown = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter)!;
    return notifications.filter((n) => {
      if (filter === 'archived') return !!n.archivedAt;
      if (n.archivedAt) return false;
      if (unreadOnly && n.readAt) return false;
      return !f.types || f.types.includes(n.type);
    });
  }, [notifications, filter, unreadOnly]);

  const run = (p: Promise<unknown>) => void p.catch((err) => toast.error(err));

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-8">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-fg">
          <Inbox className="h-5 w-5 text-fg-muted" /> Inbox
        </h1>
        <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={() => run(markAllRead(shown))} disabled={!shown.some((n) => !n.readAt)}>
          <CheckCheck className="h-3.5 w-3.5" /> Mark all as read
        </button>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-1">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={`rounded-full px-3 py-1 text-[13px] ${filter === f.id ? 'bg-accent-soft text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'}`}
          >
            {f.label}
          </button>
        ))}
        {filter !== 'archived' && (
          <label className="ml-auto flex items-center gap-2 text-[13px] text-fg-muted">
            <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} className="accent-[var(--color-accent)]" />
            Unread only
          </label>
        )}
      </div>

      {!shown.length ? (
        <div className="mt-16 text-center">
          <Inbox className="mx-auto h-8 w-8 text-fg-subtle" />
          <p className="mt-3 text-sm text-fg-muted">{filter === 'archived' ? 'Nothing archived.' : 'You’re all caught up.'}</p>
          <p className="mt-1 text-[13px] text-fg-subtle">Mentions, replies, assignments and reminders show up here.</p>
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface">
          {shown.map((n) => (
            <InboxRow
              key={n.id}
              n={n}
              href={notificationLink('', { ...n, workspaceId })}
              actorName={n.actorId ? selectMemberName(members, n.actorId) : 'Mustard'}
              actor={members.find((m) => m.uid === n.actorId)}
              onRead={(r) => run(setNotificationRead(n, r))}
              onArchive={(a) => run(setNotificationArchived(n, a))}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function InboxRow({
  n,
  href,
  actorName,
  actor,
  onRead,
  onArchive,
}: {
  n: WsNotification;
  href: string;
  actorName: string;
  actor?: { displayName: string; email: string; photoURL?: string | null };
  onRead: (read: boolean) => void;
  onArchive: (archived: boolean) => void;
}) {
  const Icon = ICON[n.type] || Bell;
  const unread = !n.readAt;
  return (
    <li className={`group relative flex gap-3 px-4 py-3 ${unread ? '' : 'opacity-75'}`}>
      <div className="relative">
        <Avatar name={actor?.displayName || actorName} email={actor?.email} src={actor?.photoURL} size="sm" />
        <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-surface-3 ring-2 ring-surface">
          <Icon className="h-2.5 w-2.5 text-fg-muted" />
        </span>
      </div>
      <Link href={href} onClick={() => unread && onRead(true)} className="min-w-0 flex-1 after:absolute after:inset-0">
        <p className="text-sm text-fg">{describeNotification(n, actorName)}</p>
        {n.payload.text && <p className="mt-0.5 line-clamp-2 text-[13px] text-fg-muted">{n.payload.text}</p>}
        <p className="mt-0.5 text-[11px] text-fg-subtle">{relativeTime(n.createdAt)}</p>
      </Link>
      <div className="relative z-10 flex items-start gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <button type="button" aria-label={unread ? 'Mark as read' : 'Mark as unread'} title={unread ? 'Mark as read' : 'Mark as unread'} className="btn btn-ghost btn-icon btn-sm" onClick={() => onRead(unread)}>
          {unread ? <CircleDot className="h-3.5 w-3.5" /> : <Circle className="h-3.5 w-3.5" />}
        </button>
        <button type="button" aria-label={n.archivedAt ? 'Unarchive' : 'Archive'} title={n.archivedAt ? 'Unarchive' : 'Archive'} className="btn btn-ghost btn-icon btn-sm" onClick={() => onArchive(!n.archivedAt)}>
          {n.archivedAt ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
        </button>
      </div>
      {unread && <span className="absolute left-1.5 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-accent" aria-label="Unread" />}
    </li>
  );
}
