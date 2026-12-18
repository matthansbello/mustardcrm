'use client';

import { create } from 'zustand';
import { collection, onSnapshot, query, where, type Unsubscribe } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { principalsFor } from '@/lib/workspace/shared/permissions';
import type { Page, Principal, Teamspace, UserPageRef, Workspace, WorkspaceMember } from '@/lib/workspace/shared/types';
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

        // --- Pages: one listener per principal the rules can prove (uid, member token). ---
        const bySource = new Map<string, Record<string, Page>>();
        const loadedSources = new Set<string>();
        // One listener per principal (uid, member token, teamspace tokens): each is provable by the rules.
        const tokens = principals;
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
          unsubs.push(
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

        unsubs.push(
          onSnapshot(query(collection(db, COLLECTIONS.members), where('workspaceId', '==', workspace.id)), (snap) => {
            const members = snap.docs.map((d) => d.data() as WorkspaceMember);
            const me = members.find((m) => m.uid === member.uid);
            set({ members, ...(me ? { member: me } : {}) });
          })
        );

        unsubs.push(
          onSnapshot(query(collection(db, COLLECTIONS.teamspaces), where('workspaceId', '==', workspace.id)), (snap) => {
            set({ teamspaces: snap.docs.map((d) => d.data() as Teamspace) });
          })
        );

        unsubs.push(
          onSnapshot(
            query(collection(db, COLLECTIONS.favorites), where('uid', '==', member.uid), where('workspaceId', '==', workspace.id)),
            (snap) => set({ favorites: snap.docs.map((d) => d.data() as UserPageRef) })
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
