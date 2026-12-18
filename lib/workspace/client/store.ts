'use client';

import { create } from 'zustand';
import { collection, limit, onSnapshot, orderBy, query, where, type Unsubscribe } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { principalsFor } from '@/lib/workspace/shared/permissions';
import type { Page, Presence, Principal, Teamspace, UserPageRef, Workspace, WorkspaceMember, WsNotification } from '@/lib/workspace/shared/types';
import { wsApi } from './api';

type Status = 'idle' | 'loading' | 'ready' | 'error';

interface WorkspaceState {
  status: Status;
  error: string | null;
  workspace: Workspace | null;
  member: WorkspaceMember | null;
  principals: Principal[];
  teamspaces: Teamspace[];
  /** Every non-row page the user can read (sidebar tree, trash, search-as-you-type). */
  pages: Record<string, Page>;
  pagesLoaded: boolean;
  members: WorkspaceMember[];
  favorites: UserPageRef[];
  /** Latest presence heartbeat per uid (filter by PRESENCE_STALE_MS when reading). */
  presence: Record<string, Presence>;
  /** The caller's 100 most recent notifications (inbox). */
  notifications: WsNotification[];
  start: () => () => void;
  /** Optimistically merge a page the server just returned (before the listener catches up). */
  upsertPage: (page: Page) => void;
}

let running: (() => void) | null = null;

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  status: 'idle',
  error: null,
  workspace: null,
  member: null,
  principals: [],
  teamspaces: [],
  pages: {},
  pagesLoaded: false,
  members: [],
  favorites: [],
  presence: {},
  notifications: [],

  upsertPage: (page) => set((s) => ({ pages: { ...s.pages, [page.id]: { ...s.pages[page.id], ...page } } })),

  start: () => {
    if (running) return () => undefined;
    let cancelled = false;
    const unsubs: Unsubscribe[] = [];
    running = () => {
      cancelled = true;
      unsubs.forEach((u) => u());
      running = null;
    };

    set({ status: 'loading', error: null });
    wsApi
      .bootstrap()
      .then(({ workspace, member, teamspaces }) => {
        if (cancelled) return;
        const principals = principalsFor(member.uid, workspace.id, member.role, member.teamspaceIds);
        set({ workspace, member, teamspaces, principals, status: 'ready' });

        // --- Pages: one listener per principal the rules can prove (uid, member token,
        // teamspace tokens). Restarted when the caller's principals change (joining or
        // leaving a teamspace).
        let pageUnsubs: Unsubscribe[] = [];
        let principalKey = '';
        const listenPages = (tokens: Principal[]) => {
          const key = [...tokens].sort().join('|');
          if (key === principalKey) return;
          principalKey = key;
          pageUnsubs.forEach((u) => u());
          pageUnsubs = [];
          const bySource = new Map<string, Record<string, Page>>();
          const loadedSources = new Set<string>();
          const publish = () => {
            const merged: Record<string, Page> = {};
            for (const map of bySource.values()) Object.assign(merged, map);
            set({ pages: merged, pagesLoaded: loadedSources.size === tokens.length });
          };
          for (const token of tokens) {
            const q = query(
              collection(db, COLLECTIONS.pages),
              where('workspaceId', '==', workspace.id),
              where('databaseId', '==', null),
              where('aclReaders', 'array-contains', token)
            );
            pageUnsubs.push(
              onSnapshot(
                q,
                (snap) => {
                  const map: Record<string, Page> = {};
                  snap.forEach((d) => {
                    map[d.id] = { ...(d.data() as Page), id: d.id };
                  });
                  bySource.set(token, map);
                  loadedSources.add(token);
                  publish();
                },
                (err) => {
                  console.error('[ws] pages listener', err);
                  set({ error: 'Lost connection to your pages. Reload to try again.' });
                }
              )
            );
          }
        };
        listenPages(principals);
        unsubs.push(() => pageUnsubs.forEach((u) => u()));

        unsubs.push(
          onSnapshot(query(collection(db, COLLECTIONS.members), where('workspaceId', '==', workspace.id)), (snap) => {
            const members = snap.docs.map((d) => d.data() as WorkspaceMember);
            const me = members.find((m) => m.uid === member.uid);
            if (me) {
              const next = principalsFor(me.uid, workspace.id, me.role, me.teamspaceIds || []);
              set({ members, member: me, principals: next });
              listenPages(next);
            } else set({ members });
          })
        );

        // Rules hide private teamspaces from non-members, so a query must prove every result is
        // readable: admins may list all; everyone else lists open/closed ones plus their own.
        {
          const parts: Record<string, Teamspace[]> = {};
          const publish = () => {
            const byId = new Map<string, Teamspace>();
            Object.values(parts).flat().forEach((t) => byId.set(t.id, t));
            set({ teamspaces: [...byId.values()] });
          };
          const listen = (key: string, q: ReturnType<typeof query>) =>
            unsubs.push(
              onSnapshot(
                q,
                (snap) => {
                  parts[key] = snap.docs.map((d) => d.data() as Teamspace);
                  publish();
                },
                (err) => console.error('[ws] teamspaces listener', err)
              )
            );
          const tsCol = collection(db, COLLECTIONS.teamspaces);
          if (member.role === 'owner' || member.role === 'admin') {
            listen('all', query(tsCol, where('workspaceId', '==', workspace.id)));
          } else {
            listen('visible', query(tsCol, where('workspaceId', '==', workspace.id), where('visibility', 'in', ['open', 'closed'])));
            listen('mine', query(tsCol, where('workspaceId', '==', workspace.id), where('memberIds', 'array-contains', member.uid)));
          }
        }

        unsubs.push(
          onSnapshot(
            query(collection(db, COLLECTIONS.favorites), where('uid', '==', member.uid), where('workspaceId', '==', workspace.id)),
            (snap) => set({ favorites: snap.docs.map((d) => d.data() as UserPageRef) })
          )
        );

        unsubs.push(
          onSnapshot(
            query(collection(db, COLLECTIONS.presence), where('workspaceId', '==', workspace.id)),
            (snap) => {
              const presence: Record<string, Presence> = {};
              snap.forEach((d) => {
                const p = d.data() as Presence;
                presence[p.uid] = p;
              });
              set({ presence });
            },
            () => undefined
          )
        );

        unsubs.push(
          onSnapshot(
            query(
              collection(db, COLLECTIONS.notifications),
              where('recipientId', '==', member.uid),
              where('workspaceId', '==', workspace.id),
              orderBy('createdAt', 'desc'),
              limit(100)
            ),
            (snap) => set({ notifications: snap.docs.map((d) => ({ ...(d.data() as WsNotification), id: d.id })) }),
            (err) => console.error('[ws] notifications listener', err)
          )
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        set({ status: 'error', error: err instanceof Error ? err.message : 'Could not open the workspace.' });
        running = null;
      });

    return () => running?.();
  },
}));

/** Selector helpers */
export const selectMemberName = (members: WorkspaceMember[], uid: string) =>
  members.find((m) => m.uid === uid)?.displayName || (uid.startsWith('automation:') ? 'Automation' : 'Unknown');

export function useWorkspaceId(): string {
  return useWorkspaceStore((s) => s.workspace?.id || '');
}

export function usePrincipals(): Principal[] {
  return useWorkspaceStore((s) => s.principals);
}
