'use client';
/**
 * Client side of the AI autofill property: Generate / Regenerate for one row, "Fill all rows"
 * jobs, and a live view of the caller's jobs (ws_ai_jobs is readable by its creator).
 */
import { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { AiAutofillJob } from '@/lib/workspace/shared/aiAutofill';
import type { PropertyValue } from '@/lib/workspace/shared/types';
import { wsRequest } from './api';
import { useWorkspaceStore } from './store';

export interface AutofillOutcomeDto {
  propertyId: string;
  status: 'filled' | 'skipped' | 'empty' | 'blocked' | 'error';
  code?: string;
  message?: string;
  value?: PropertyValue;
}

export const aiAutofillApi = {
  generate: (pageId: string, propertyIds?: string[]) =>
    wsRequest<{ outcomes: AutofillOutcomeDto[] }>('/api/ws/ai/autofill', { method: 'POST', body: JSON.stringify({ pageId, propertyIds }) }),
  fillAll: (databaseId: string, propertyId: string, force = false) =>
    wsRequest<{ jobId: string; existing?: boolean }>('/api/ws/ai/autofill/jobs', { method: 'POST', body: JSON.stringify({ action: 'start', databaseId, propertyId, force }) }),
  cancel: (jobId: string) => wsRequest<{ ok: true }>('/api/ws/ai/autofill/jobs', { method: 'POST', body: JSON.stringify({ action: 'cancel', jobId }) }),
};

/** One job, live. */
export function useAiJob(jobId: string | null): AiAutofillJob | null {
  const [job, setJob] = useState<AiAutofillJob | null>(null);
  useEffect(() => {
    if (!jobId) {
      setJob(null);
      return;
    }
    return onSnapshot(
      doc(db, COLLECTIONS.aiJobs, jobId),
      (snap) => setJob(snap.exists() ? ({ ...(snap.data() as AiAutofillJob), id: snap.id }) : null),
      () => setJob(null)
    );
  }, [jobId]);
  return job;
}

/** The caller's newest fill-all job for this property (running or just finished), live. */
export function useLatestAutofillJob(databaseId: string, propertyId: string): AiAutofillJob | null {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const [job, setJob] = useState<AiAutofillJob | null>(null);
  useEffect(() => {
    if (!workspaceId || !uid) return;
    // The rules require workspaceId + createdBy filters on list queries.
    const q = query(collection(db, COLLECTIONS.aiJobs), where('workspaceId', '==', workspaceId), where('createdBy', '==', uid), where('databaseId', '==', databaseId));
    return onSnapshot(
      q,
      (snap) => {
        const jobs = snap.docs
          .map((d) => ({ ...(d.data() as AiAutofillJob), id: d.id }))
          .filter((j) => j.kind === 'autofill_all' && j.propertyId === propertyId)
          .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
        setJob(jobs[0] ?? null);
      },
      () => setJob(null)
    );
  }, [workspaceId, uid, databaseId, propertyId]);
  return job;
}
