'use client';

import React from 'react';
import { Avatar } from '@/components/ui/Avatar';
import { useRowEditors } from '@/lib/workspace/client/presence';
import { selectMemberName, useWorkspaceStore } from '@/lib/workspace/client/store';

/** "Ana is editing" marker for a database row (Firestore presence, not live cursors). */
export function RowEditors({ rowId, compact = false }: { rowId: string; compact?: boolean }) {
  const editors = useRowEditors(rowId);
  const members = useWorkspaceStore((s) => s.members);
  if (!editors.length) return null;
  const first = members.find((m) => m.uid === editors[0].uid);
  const label = `${selectMemberName(members, editors[0].uid)}${editors.length > 1 ? ` +${editors.length - 1}` : ''} is editing`;
  return (
    <span className="pointer-events-none inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 py-0.5 pl-0.5 pr-1.5 text-[11px] text-emerald-200" title={label} aria-label={label}>
      <span className="scale-[0.65] -m-1.5">
        <Avatar name={first?.displayName} email={first?.email} src={first?.photoURL} size="sm" />
      </span>
      {!compact && <span className="truncate">{label}</span>}
    </span>
  );
}
