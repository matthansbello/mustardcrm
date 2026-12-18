'use client';

import { useEffect, useMemo } from 'react';
import { deleteDoc, doc, setDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { COLLECTIONS, PRESENCE_HEARTBEAT_MS, PRESENCE_STALE_MS } from '@/lib/workspace/shared/config';
import type { Presence } from '@/lib/workspace/shared/types';
import { useWorkspaceStore } from './store';

/**
 * Presence heartbeat (ws_presence/{workspaceId}_{uid}): which page each person has open and
 * whether they're typing. Powers "who's online", the avatars at the top of a page and the
 * "X is editing" marker on database rows. Written only on change and every 45 s while the
 * tab is visible, so a 50-person team costs a few thousand writes a day.
 */
let current: { workspaceId: string; uid: string; pageId: string | null; editing: boolean } | null = null;
/** The page the tab shows; `current.pageId` points at a database row only while it's being edited. */
let viewing: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let editingTimer: ReturnType<typeof setTimeout> | null = null;
let lastWrite = '';

function write(force = false) {
  if (!current || typeof document === 'undefined' || document.visibilityState === 'hidden') return;
  const key = `${current.pageId}|${current.editing}`;
  if (!force && key === lastWrite) return;
  lastWrite = key;
  const data: Presence = { workspaceId: current.workspaceId, uid: current.uid, pageId: current.pageId, editing: current.editing, at: new Date().toISOString() };
  void setDoc(doc(db, COLLECTIONS.presence, `${current.workspaceId}_${current.uid}`), data).catch(() => undefined);
}

function onVisibility() {
  if (document.visibilityState === 'visible') write(true);
}

export function startPresence(workspaceId: string, uid: string): () => void {
  current = { workspaceId, uid, pageId: null, editing: false };
  lastWrite = '';
  write(true);
  timer = setInterval(() => write(true), PRESENCE_HEARTBEAT_MS);
  document.addEventListener('visibilitychange', onVisibility);
  const leave = () => {
    if (current) void deleteDoc(doc(db, COLLECTIONS.presence, `${current.workspaceId}_${current.uid}`)).catch(() => undefined);
  };
  window.addEventListener('pagehide', leave);
  return () => {
    if (timer) clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', leave);
    leave();
    current = null;
  };
}

/** The page (or database row) this tab is showing. */
export function setPresencePage(pageId: string | null) {
  viewing = pageId;
  if (!current || current.pageId === pageId) return;
  current.pageId = pageId;
  current.editing = false;
  write();
}

/**
 * Call on every local edit of a page or database row; "editing" clears after 20 s without
 * one, and presence returns to the page being viewed.
 */
export function markEditing(pageId?: string) {
  if (!current) return;
  const target = pageId || viewing;
  if (!current.editing || current.pageId !== target) {
    current.editing = true;
    current.pageId = target;
    write();
  }
  if (editingTimer) clearTimeout(editingTimer);
  editingTimer = setTimeout(() => {
    if (current) {
      current.editing = false;
      current.pageId = viewing;
      write();
    }
  }, 20_000);
}

/** People (other than you) editing one database row right now. */
export function useRowEditors(rowId: string): Presence[] {
  const presence = useWorkspaceStore((s) => s.presence);
  const me = useWorkspaceStore((s) => s.member?.uid);
  return useMemo(() => {
    const now = Date.now();
    return Object.values(presence).filter((p) => p.uid !== me && p.editing && p.pageId === rowId && fresh(p, now));
  }, [presence, me, rowId]);
}

const fresh = (p: Presence, now: number) => now - new Date(p.at).getTime() < PRESENCE_STALE_MS;

/** Other people currently on `pageId` (fresh heartbeats only). */
export function usePagePresence(pageId: string | null | undefined): Presence[] {
  const presence = useWorkspaceStore((s) => s.presence);
  const me = useWorkspaceStore((s) => s.member?.uid);
  return useMemo(() => {
    const now = Date.now();
    return Object.values(presence).filter((p) => p.uid !== me && p.pageId && p.pageId === pageId && fresh(p, now));
  }, [presence, me, pageId]);
}

/** uid → presence for everyone else who is online (any page). */
export function useOnline(): Presence[] {
  const presence = useWorkspaceStore((s) => s.presence);
  const me = useWorkspaceStore((s) => s.member?.uid);
  return useMemo(() => {
    const now = Date.now();
    return Object.values(presence).filter((p) => p.uid !== me && fresh(p, now));
  }, [presence, me]);
}

/** rowId → people editing it, for "X is editing" markers in database views. */
export function useEditingRows(): Map<string, Presence[]> {
  const presence = useWorkspaceStore((s) => s.presence);
  const me = useWorkspaceStore((s) => s.member?.uid);
  return useMemo(() => {
    const now = Date.now();
    const map = new Map<string, Presence[]>();
    for (const p of Object.values(presence)) {
      if (p.uid === me || !p.editing || !p.pageId || !fresh(p, now)) continue;
      map.set(p.pageId, [...(map.get(p.pageId) || []), p]);
    }
    return map;
  }, [presence, me]);
}

/** Mount once in the workspace shell. */
export function usePresenceHeartbeat() {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id);
  const uid = useWorkspaceStore((s) => s.member?.uid);
  useEffect(() => {
    if (!workspaceId || !uid) return;
    return startPresence(workspaceId, uid);
  }, [workspaceId, uid]);
}
