'use client';

import React, { useMemo, useState } from 'react';
import { Lock, Search, Users } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { PageIcon } from '@/components/workspace/PageIcon';
import { movePage } from '@/lib/workspace/client/actions';
import { usePrincipals, useWorkspaceStore } from '@/lib/workspace/client/store';
import { childrenOf, privateRoots, teamspaceRoots } from '@/lib/workspace/client/tree';
import { canEdit } from '@/lib/workspace/shared/permissions';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import { keyAfter, lastKey } from '@/lib/workspace/shared/sortKey';
import type { Page } from '@/lib/workspace/shared/types';

interface Target {
  key: string;
  label: string;
  hint: string;
  parent: ParentRef;
  page?: Page;
  icon: 'teamspace' | 'private' | 'page';
}

/** "Move to": the user's teamspaces, Private, or any page they can edit (not this page's subtree). */
export function MoveDialog({ page, open, onClose }: { page: Page; open: boolean; onClose: () => void }) {
  const pages = useWorkspaceStore((s) => s.pages);
  const teamspaces = useWorkspaceStore((s) => s.teamspaces);
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const principals = usePrincipals();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);

  const targets = useMemo<Target[]>(() => {
    const out: Target[] = [{ key: 'private', label: 'Private', hint: 'Only you', parent: { type: 'private' }, icon: 'private' }];
    for (const t of teamspaces) out.push({ key: `ts:${t.id}`, label: t.name, hint: 'Teamspace', parent: { type: 'teamspace', id: t.id }, icon: 'teamspace' });
    for (const p of Object.values(pages)) {
      if (p.id === page.id || p.ancestorIds.includes(page.id) || p.deletedAt || p.archivedAt || p.databaseId || p.isDatabaseContainer) continue;
      if (!canEdit(p, principals) || p.locked) continue;
      const path = p.ancestorIds.map((id) => pages[id]?.title || 'Untitled').join(' / ');
      out.push({ key: p.id, label: p.title || 'Untitled', hint: path, parent: { type: 'page', id: p.id }, page: p, icon: 'page' });
    }
    return out;
  }, [pages, teamspaces, principals, page.id]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s ? targets.filter((t) => t.label.toLowerCase().includes(s) || t.hint.toLowerCase().includes(s)) : targets;
    return list.slice(0, 60);
  }, [targets, q]);

  const move = async (t: Target) => {
    const siblings = t.parent.type === 'page' ? childrenOf(pages, t.parent.id) : t.parent.type === 'teamspace' ? teamspaceRoots(pages, t.parent.id) : privateRoots(pages, uid);
    setBusy(true);
    const moved = await movePage(page, t.parent, keyAfter(lastKey(siblings.filter((s) => s.id !== page.id))));
    setBusy(false);
    if (moved) onClose();
  };

  return (
    <Modal isOpen={open} onClose={onClose} title="Move to" description={`Choose a new home for “${page.title || 'Untitled'}”. It keeps its sub-pages.`} size="md" locked={busy}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages, teamspaces…" aria-label="Search destinations" className="input pl-9" />
      </div>
      <ul className="mt-3 max-h-[50vh] overflow-y-auto">
        {shown.map((t) => (
          <li key={t.key}>
            <button type="button" disabled={busy} onClick={() => void move(t)} className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left hover:bg-surface-2 disabled:opacity-50">
              {t.icon === 'page' ? <PageIcon icon={t.page?.icon} size={16} /> : t.icon === 'private' ? <Lock className="h-4 w-4 text-fg-subtle" /> : <Users className="h-4 w-4 text-fg-subtle" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-fg">{t.label}</span>
                {t.hint && <span className="block truncate text-[12px] text-fg-subtle">{t.hint}</span>}
              </span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="px-2 py-4 text-center text-sm text-fg-subtle">No matching destinations.</li>}
      </ul>
    </Modal>
  );
}
