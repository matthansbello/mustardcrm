'use client';

import React from 'react';
import { Avatar } from '@/components/ui/Avatar';
import { usePagePresence } from '@/lib/workspace/client/presence';
import { useWorkspaceStore } from '@/lib/workspace/client/store';

/** Faces of the other people who have this page open; a dot marks anyone typing. */
export function PresenceAvatars({ pageId, max = 4 }: { pageId: string; max?: number }) {
  const here = usePagePresence(pageId);
  const members = useWorkspaceStore((s) => s.members);
  if (!here.length) return null;
  const people = here.map((p) => ({ p, m: members.find((x) => x.uid === p.uid) })).filter((x) => x.m);
  const shown = people.slice(0, max);
  const names = people.map(({ p, m }) => `${m!.displayName}${p.editing ? ' (editing)' : ''}`).join(', ');
  return (
    <div className="hidden items-center sm:flex" title={`Also here: ${names}`} aria-label={`Also viewing: ${names}`}>
      {shown.map(({ p, m }) => (
        <span key={p.uid} className="relative -ml-1.5 rounded-full ring-2 ring-canvas first:ml-0">
          <Avatar name={m!.displayName} email={m!.email} src={m!.photoURL} size="sm" />
          {p.editing && <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-canvas" />}
        </span>
      ))}
      {people.length > max && <span className="ml-1 text-[12px] text-fg-subtle">+{people.length - max}</span>}
    </div>
  );
}
