'use client';

import { useEffect, useState } from 'react';
import { collection, doc, getDoc, limit, onSnapshot, orderBy, query, updateDoc, where, writeBatch } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { Activity, AuditEntry, CommentThread, PageStats, PageVersion, WsComment, WsNotification } from '@/lib/workspace/shared/types';
import { useWorkspaceStore } from './store';

/** All threads and comments of a page (every kind), live. */
export function usePageComments(pageId: string | null | undefined): { threads: CommentThread[]; comments: WsComment[]; loading: boolean } {
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [comments, setComments] = useState<WsComment[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!pageId) return;
    setLoading(true);
    const a = onSnapshot(
      query(collection(db, COLLECTIONS.threads), where('pageId', '==', pageId)),
      (snap) => {
        setThreads(snap.docs.map((d) => d.data() as CommentThread).filter((t) => !t.deletedAt));
        setLoading(false);
      },
      () => setLoading(false)
    );
    const b = onSnapshot(
      query(collection(db, COLLECTIONS.comments), where('pageId', '==', pageId)),
      (snap) => setComments(snap.docs.map((d) => d.data() as WsComment).sort((x, y) => x.createdAt.localeCompare(y.createdAt))),
      () => undefined
    );
    return () => {
      a();
      b();
    };
  }, [pageId]);
  return { threads, comments, loading };
}

/** The page's Updates feed (newest first). */
export function useActivity(pageId: string | null | undefined, max = 60): Activity[] {
  const [items, setItems] = useState<Activity[]>([]);
  useEffect(() => {
    if (!pageId) return;
    return onSnapshot(
      query(collection(db, COLLECTIONS.activity), where('pageId', '==', pageId), orderBy('at', 'desc'), limit(max)),
      (snap) => setItems(snap.docs.map((d) => d.data() as Activity)),
      () => setItems([])
    );
  }, [pageId, max]);
  return items;
}

/** Content versions of a page (newest first). */
export function useVersions(pageId: string | null | undefined, enabled = true): { versions: PageVersion[]; loading: boolean } {
  const [versions, setVersions] = useState<PageVersion[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!pageId || !enabled) return;
    return onSnapshot(
      query(collection(db, COLLECTIONS.versions), where('pageId', '==', pageId), orderBy('createdAt', 'desc'), limit(200)),
      (snap) => {
        setVersions(snap.docs.map((d) => d.data() as PageVersion));
        setLoading(false);
      },
      () => setLoading(false)
    );
  }, [pageId, enabled]);
  return { versions, loading };
}

export function usePageStats(pageId: string | null | undefined): PageStats | null {
  const [stats, setStats] = useState<PageStats | null>(null);
  useEffect(() => {
    if (!pageId) return;
    let alive = true;
    getDoc(doc(db, COLLECTIONS.pageStats, pageId))
      .then((s) => alive && setStats((s.data() as PageStats | undefined) ?? null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [pageId]);
  return stats;
}

/** Workspace audit log (admins only; rules deny everyone else). */
export function useAuditLog(enabled: boolean, max = 200): { entries: AuditEntry[]; error: string | null } {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || !workspaceId) return;
    return onSnapshot(
      query(collection(db, COLLECTIONS.audit), where('workspaceId', '==', workspaceId), orderBy('at', 'desc'), limit(max)),
      (snap) => setEntries(snap.docs.map((d) => d.data() as AuditEntry)),
      (err) => setError(err.message)
    );
  }, [enabled, workspaceId, max]);
  return { entries, error };
}

// --- Inbox -------------------------------------------------------------------

export async function setNotificationRead(n: Pick<WsNotification, 'id'>, read: boolean) {
  await updateDoc(doc(db, COLLECTIONS.notifications, n.id), { readAt: read ? new Date().toISOString() : null });
}

export async function setNotificationArchived(n: Pick<WsNotification, 'id'>, archived: boolean) {
  const now = new Date().toISOString();
  await updateDoc(doc(db, COLLECTIONS.notifications, n.id), archived ? { archivedAt: now, readAt: now } : { archivedAt: null });
}

export async function markAllRead(items: WsNotification[]) {
  const unread = items.filter((n) => !n.readAt);
  const now = new Date().toISOString();
  for (let i = 0; i < unread.length; i += 400) {
    const batch = writeBatch(db);
    unread.slice(i, i + 400).forEach((n) => batch.update(doc(db, COLLECTIONS.notifications, n.id), { readAt: now }));
    await batch.commit();
  }
}

export function useUnreadCount(): number {
  return useWorkspaceStore((s) => s.notifications.filter((n) => !n.readAt && !n.archivedAt).length);
}
