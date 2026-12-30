'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, auth } from '@/lib/firebase/client';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { canEdit, effectiveRole, memberToken, roleAtLeast } from '@/lib/workspace/shared/permissions';
import type {
  Database,
  DatabaseView,
  Page,
  PageRole,
  Principal,
  PropertyValue,
  UserPageRef,
} from '@/lib/workspace/shared/types';
import { useWorkspaceStore } from './store';

type Loadable<T> = { data: T | null; loading: boolean; error: string | null };

function friendly(err: unknown): string {
  const code = (err as { code?: string })?.code;
  if (code === 'permission-denied') return 'You don’t have access to this page.';
  return err instanceof Error ? err.message : 'Something went wrong.';
}

/** Live single page (works for database rows too, which aren't in the sidebar store). */
export function usePageDoc(pageId: string | null | undefined): Loadable<Page> {
  const cached = useWorkspaceStore((s) => (pageId ? s.pages[pageId] : undefined));
  const [state, setState] = useState<Loadable<Page>>({ data: cached ?? null, loading: !cached, error: null });
  useEffect(() => {
    if (!pageId) return;
    return onSnapshot(
      doc(db, COLLECTIONS.pages, pageId),
      (snap) => setState({ data: snap.exists() ? ({ ...(snap.data() as Page), id: snap.id }) : null, loading: false, error: snap.exists() ? null : 'This page doesn’t exist.' }),
      (err) => setState({ data: null, loading: false, error: friendly(err) })
    );
  }, [pageId]);
  return state;
}

export function useDatabase(databaseId: string | null | undefined): Loadable<Database> {
  const [state, setState] = useState<Loadable<Database>>({ data: null, loading: true, error: null });
  useEffect(() => {
    if (!databaseId) return;
    return onSnapshot(
      doc(db, COLLECTIONS.databases, databaseId),
      (snap) => setState({ data: snap.exists() ? (snap.data() as Database) : null, loading: false, error: snap.exists() ? null : 'This database was deleted.' }),
      (err) => setState({ data: null, loading: false, error: friendly(err) })
    );
  }, [databaseId]);
  return state;
}

/** Views of a database. The query must constrain containerPageId so rules can be proven. */
export function useViews(databaseId: string | null | undefined, containerPageId: string | null | undefined): Loadable<DatabaseView[]> {
  const [state, setState] = useState<Loadable<DatabaseView[]>>({ data: null, loading: true, error: null });
  useEffect(() => {
    if (!databaseId || !containerPageId) return;
    const q = query(
      collection(db, COLLECTIONS.views),
      where('containerPageId', '==', containerPageId),
      where('databaseId', '==', databaseId)
    );
    return onSnapshot(
      q,
      (snap) => {
        const views = snap.docs.map((d) => d.data() as DatabaseView);
        views.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
        setState({ data: views, loading: false, error: null });
      },
      (err) => setState({ data: null, loading: false, error: friendly(err) })
    );
  }, [databaseId, containerPageId]);
  return state;
}

/** The token to query rows with: rows share their container page's ACL. */
export function rowQueryToken(containerPage: Page | null, principals: Principal[]): Principal | null {
  if (!containerPage) return null;
  const readers = new Set(containerPage.aclReaders || []);
  return principals.find((p) => readers.has(p)) ?? null;
}

/** Live rows of a database (≤ CLIENT_QUERY_ROW_LIMIT, filtered/sorted client-side). */
/**
 * Every live page in a database: its rows **and** its row templates (`isTemplate`). Callers
 * split them (useDatabaseData): templates must never be shown or counted as rows.
 */
export function useRows(databaseId: string | null | undefined, token: Principal | null): Loadable<Page[]> {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id);
  const [state, setState] = useState<Loadable<Page[]>>({ data: null, loading: true, error: null });
  useEffect(() => {
    if (!databaseId || !token || !workspaceId) return;
    const q = query(
      collection(db, COLLECTIONS.pages),
      where('workspaceId', '==', workspaceId),
      where('databaseId', '==', databaseId),
      where('deletedAt', '==', null),
      where('aclReaders', 'array-contains', token)
    );
    return onSnapshot(
      q,
      (snap) => setState({ data: snap.docs.map((d) => ({ ...(d.data() as Page), id: d.id })), loading: false, error: null }),
      (err) => setState({ data: null, loading: false, error: friendly(err) })
    );
  }, [databaseId, token, workspaceId]);
  return state;
}

/** The current user's role on a page, and convenience flags. */
export function usePageAccess(page: Page | null | undefined): { role: PageRole | null; canEdit: boolean; canComment: boolean; isAdmin: boolean } {
  const principals = useWorkspaceStore((s) => s.principals);
  const wsRole = useWorkspaceStore((s) => s.member?.role);
  return useMemo(() => {
    const role = page ? effectiveRole(page.acl, principals) : null;
    return {
      role,
      canEdit: !!page && canEdit(page, principals) && !page.deletedAt,
      canComment: !!page && roleAtLeast(role, 'can_comment') && !page.deletedAt,
      isAdmin: wsRole === 'owner' || wsRole === 'admin',
    };
  }, [page, principals, wsRole]);
}

// ---------------------------------------------------------------------------
// Client writes (only the fields firestore.rules lets clients change)
// ---------------------------------------------------------------------------

function stamp() {
  const uid = auth.currentUser?.uid || '';
  const now = new Date().toISOString();
  return { updatedAt: now, updatedBy: uid, lastEditedAt: now, lastEditedBy: uid };
}

export async function updatePage(
  pageId: string,
  patch: Partial<Pick<Page, 'title' | 'icon' | 'cover' | 'sortKey' | 'locked'>>
): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.pages, pageId), { ...patch, ...stamp() });
}

export async function setRowProperty(pageId: string, propertyId: string, value: PropertyValue | undefined): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.pages, pageId), {
    [`properties.${propertyId}`]: value === undefined ? deleteField() : value,
    ...stamp(),
  });
}

export async function updateDatabase(
  databaseId: string,
  patch: Partial<Pick<Database, 'title' | 'description' | 'properties' | 'propertyOrder' | 'defaultTemplateId'>>
): Promise<void> {
  const uid = auth.currentUser?.uid || '';
  await updateDoc(doc(db, COLLECTIONS.databases, databaseId), { ...patch, updatedAt: new Date().toISOString(), updatedBy: uid });
}

export async function saveView(view: DatabaseView): Promise<void> {
  await setDoc(doc(db, COLLECTIONS.views, view.id), view);
}

export async function updateView(viewId: string, patch: Partial<DatabaseView>): Promise<void> {
  const uid = auth.currentUser?.uid || '';
  await updateDoc(doc(db, COLLECTIONS.views, viewId), { ...patch, updatedAt: new Date().toISOString(), updatedBy: uid });
}

export async function deleteView(viewId: string): Promise<void> {
  await deleteDoc(doc(db, COLLECTIONS.views, viewId));
}

export async function setFavorite(workspaceId: string, pageId: string, on: boolean, sortKey: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const ref = doc(db, COLLECTIONS.favorites, `${uid}_${pageId}`);
  if (!on) return deleteDoc(ref);
  const now = new Date().toISOString();
  const data: UserPageRef = { id: ref.id, uid, workspaceId, pageId, sortKey, createdAt: now, updatedAt: now };
  await setDoc(ref, data);
}

/** Remember a visit for "Recently visited" on Home. Fire-and-forget. */
export function recordVisit(workspaceId: string, pageId: string) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const ref = doc(db, COLLECTIONS.recents, `${uid}_${pageId}`);
  const now = new Date().toISOString();
  const data: UserPageRef = { id: ref.id, uid, workspaceId, pageId, sortKey: now, createdAt: now, updatedAt: now };
  setDoc(ref, data).catch(() => undefined);
}

export function useRecents(limitTo = 12): UserPageRef[] {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id);
  const uid = useWorkspaceStore((s) => s.member?.uid);
  const [items, setItems] = useState<UserPageRef[]>([]);
  useEffect(() => {
    if (!workspaceId || !uid) return;
    const q = query(collection(db, COLLECTIONS.recents), where('uid', '==', uid), where('workspaceId', '==', workspaceId));
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as UserPageRef);
        list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        setItems(list.slice(0, limitTo));
      },
      () => setItems([])
    );
  }, [workspaceId, uid, limitTo]);
  return items;
}

export { memberToken };
