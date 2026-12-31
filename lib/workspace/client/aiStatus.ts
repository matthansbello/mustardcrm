'use client';
/**
 * AI availability for the UI (GET /api/ws/ai/status), fetched once per session and shared by
 * every AI entry point. `available` false hides them (AI off, no model configured, or guest).
 * Page-level checks (inherited "AI excluded", teamspace switch) use the pages already in the
 * workspace store, so they cost no request; the server re-checks on every call regardless.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { AiLimits, Page, Teamspace } from '@/lib/workspace/shared/types';
import { wsRequest } from './api';
import { useWorkspaceStore } from './store';

export interface AiStatus {
  enabled: boolean;
  configured: boolean;
  allowedForRole: boolean;
  available: boolean;
  imageGeneration: boolean;
  limits: AiLimits;
  usage: { month: string; userTokens: number; workspaceTokens: number };
}

let current: AiStatus | null = null;
let inflight: Promise<AiStatus | null> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Re-fetch (after changing AI settings, or after a call that may have hit a limit). */
export function refreshAiStatus(): Promise<AiStatus | null> {
  inflight = wsRequest<AiStatus>('/api/ws/ai/status')
    .then((s) => {
      current = s;
      emit();
      return s;
    })
    .catch(() => {
      current = current ?? null;
      return current;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function getAiStatus(): AiStatus | null {
  return current;
}

/** The caller's AI status; null while loading (treat as unavailable). */
export function useAiStatus(): AiStatus | null {
  const status = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => null
  );
  useEffect(() => {
    if (!current && !inflight) void refreshAiStatus();
  }, []);
  return status;
}

/** Why AI can't use this page, from the store's copy of it and its ancestors; null when allowed. */
export function aiPageBlock(
  page: Pick<Page, 'id' | 'aiExcluded' | 'ancestorIds' | 'teamspaceId'> | null | undefined,
  pages: Record<string, Page>,
  teamspaces: Teamspace[]
): { reason: 'excluded' | 'inherited' | 'teamspace_off'; fromPageId?: string } | null {
  if (!page) return null;
  if (page.aiExcluded) return { reason: 'excluded' };
  for (const id of page.ancestorIds ?? []) if (pages[id]?.aiExcluded) return { reason: 'inherited', fromPageId: id };
  if (page.teamspaceId && teamspaces.find((t) => t.id === page.teamspaceId)?.aiEnabled === false) return { reason: 'teamspace_off' };
  return null;
}

/** True when AI entry points should show on this page. */
export function useAiOnPage(pageId: string | null | undefined): boolean {
  const status = useAiStatus();
  const blocked = useWorkspaceStore((s) => (pageId ? aiPageBlock(s.pages[pageId], s.pages, s.teamspaces) !== null : false));
  return !!status?.available && !blocked;
}
