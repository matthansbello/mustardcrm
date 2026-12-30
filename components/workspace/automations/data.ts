'use client';

import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { rowQueryToken, useDatabase, usePageDoc, useRows } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { canEdit } from '@/lib/workspace/shared/permissions';
import type { ChatWebhook, Database, Page } from '@/lib/workspace/shared/types';

/** Google Chat webhooks configured in the workspace (names only; URLs are server-side). */
export function useChatWebhooks(): ChatWebhook[] {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id);
  const [hooks, setHooks] = useState<ChatWebhook[]>([]);
  useEffect(() => {
    if (!workspaceId) return;
    return onSnapshot(
      query(collection(db, COLLECTIONS.chatWebhooks), where('workspaceId', '==', workspaceId)),
      (snap) => setHooks(snap.docs.map((d) => ({ ...(d.data() as ChatWebhook), id: d.id })).sort((a, b) => a.name.localeCompare(b.name))),
      () => setHooks([])
    );
  }, [workspaceId]);
  return hooks;
}

export interface DatabaseOption {
  databaseId: string;
  title: string;
}

/** Full-page databases the user can edit (targets for add_page / edit_pages), plus `current`. */
export function useEditableDatabases(current: Database | null): DatabaseOption[] {
  const pages = useWorkspaceStore((s) => s.pages);
  const principals = useWorkspaceStore((s) => s.principals);
  return useMemo(() => {
    const out = new Map<string, DatabaseOption>();
    if (current) out.set(current.id, { databaseId: current.id, title: current.title || 'Untitled database' });
    for (const p of Object.values(pages)) {
      if (!p.isDatabaseContainer || !p.containedDatabaseId || p.deletedAt || !canEdit(p, principals)) continue;
      if (!out.has(p.containedDatabaseId)) out.set(p.containedDatabaseId, { databaseId: p.containedDatabaseId, title: p.title || 'Untitled database' });
    }
    return [...out.values()].sort((a, b) => (a.databaseId === current?.id ? -1 : b.databaseId === current?.id ? 1 : a.title.localeCompare(b.title)));
  }, [pages, principals, current]);
}

/** Schema + rows/templates of a target database (for value editors and pickers). */
export function useTargetDatabase(databaseId: string | null | undefined, current: Database | null): { database: Database | null; rows: Page[]; templates: Page[] } {
  const isCurrent = !!current && databaseId === current.id;
  const loaded = useDatabase(isCurrent ? null : databaseId);
  const database = isCurrent ? current : loaded.data;
  const principals = useWorkspaceStore((s) => s.principals);
  const container = usePageDoc(database?.containerPageId);
  const token = rowQueryToken(container.data, principals);
  const rows = useRows(database?.id, token);
  return useMemo(() => {
    const all = rows.data || [];
    return {
      database: database ?? null,
      rows: all.filter((p) => !p.isTemplate).sort((a, b) => (a.title || '').localeCompare(b.title || '')).slice(0, 500),
      templates: all.filter((p) => p.isTemplate),
    };
  }, [database, rows.data]);
}
