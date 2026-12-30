'use client';

import { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import type { AutomationActionRequest, AutomationCreateInput, AutomationPreviewInput, AutomationRunButtonInput } from '@/lib/workspace/shared/automationSchemas';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { Automation, AutomationRun } from '@/lib/workspace/shared/types';
import { wsRequest } from './api';

/** Automations API (/api/ws/automations). Listing is live through Firestore (hooks below). */
export const automationsApi = {
  create: (input: AutomationCreateInput) =>
    wsRequest<{ automation: Automation; webhookUrl?: string }>('/api/ws/automations', { method: 'POST', body: JSON.stringify(input) }),

  action: (automationId: string, input: AutomationActionRequest) =>
    wsRequest<{ ok: true; automation?: Automation; webhookUrl?: string }>(`/api/ws/automations/${encodeURIComponent(automationId)}`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  preview: (input: AutomationPreviewInput) =>
    wsRequest<{ total: number; count: number; pages: { id: string; title: string }[] }>('/api/ws/automations/preview', { method: 'POST', body: JSON.stringify(input) }),

  retry: (runId: string) => wsRequest<{ run: AutomationRun | null }>(`/api/ws/automations/runs/${encodeURIComponent(runId)}/retry`, { method: 'POST', body: '{}' }),

  run: (input: AutomationRunButtonInput) =>
    wsRequest<{ ok: boolean; error: string | null; runs?: AutomationRun[] }>('/api/ws/automations/run', { method: 'POST', body: JSON.stringify(input) }),
};

type Live<T> = { data: T; loading: boolean; error: string | null };

function friendly(err: unknown): string {
  return (err as { code?: string })?.code === 'permission-denied' ? 'You don’t have access to this database.' : err instanceof Error ? err.message : 'Something went wrong.';
}

/** A database's automations, live. The query constrains containerPageId so the rules can be proven. */
export function useAutomations(databaseId: string | null | undefined, containerPageId: string | null | undefined): Live<Automation[]> {
  const [state, setState] = useState<Live<Automation[]>>({ data: [], loading: true, error: null });
  useEffect(() => {
    if (!databaseId || !containerPageId) return;
    const q = query(collection(db, COLLECTIONS.automations), where('containerPageId', '==', containerPageId), where('databaseId', '==', databaseId));
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ ...(d.data() as Automation), id: d.id }));
        list.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
        setState({ data: list, loading: false, error: null });
      },
      (err) => setState({ data: [], loading: false, error: friendly(err) })
    );
  }, [databaseId, containerPageId]);
  return state;
}

/**
 * Recent runs of a database's automations (newest first), live. Needs the composite index
 * ws_automation_runs (containerPageId ASC, databaseId ASC, startedAt DESC).
 */
export function useAutomationRuns(databaseId: string | null | undefined, containerPageId: string | null | undefined, max = 100, enabled = true): Live<AutomationRun[]> {
  const [state, setState] = useState<Live<AutomationRun[]>>({ data: [], loading: true, error: null });
  useEffect(() => {
    if (!enabled || !databaseId || !containerPageId) return;
    const q = query(
      collection(db, COLLECTIONS.automationRuns),
      where('containerPageId', '==', containerPageId),
      where('databaseId', '==', databaseId),
      orderBy('startedAt', 'desc'),
      limit(max)
    );
    return onSnapshot(
      q,
      (snap) => setState({ data: snap.docs.map((d) => ({ ...(d.data() as AutomationRun), id: d.id })), loading: false, error: null }),
      (err) => setState({ data: [], loading: false, error: friendly(err) })
    );
  }, [databaseId, containerPageId, max, enabled]);
  return state;
}
