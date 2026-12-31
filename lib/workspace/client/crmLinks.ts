'use client';
/**
 * Browser cache of CRM records resolved for the signed-in person (crm_link cells).
 *
 * Memory only (never IndexedDB or the offline copy): records are whatever the server says
 * this uid may see, and the cache is dropped as soon as the signed-in user changes. Cells
 * ask for ids with `requestCrmRecords`; requests made in the same tick are batched per
 * collection (≤ MAX_RESOLVE_IDS ids per call).
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { auth } from '@/lib/firebase/client';
import { MAX_RESOLVE_IDS, crmCollectionOf, type CrmCollection, type CrmRecordView } from '@/lib/workspace/shared/crmLink';
import type { PropertyDef, RowRecord } from '@/lib/workspace/shared/types';
import { asStringArray } from '@/lib/workspace/shared/query';
import { wsRequest } from './api';

const key = (collection: string, id: string) => `${collection}/${id}`;

interface CrmLinkState {
  /** Who the cached records were resolved for. */
  uid: string;
  records: Record<string, CrmRecordView>;
  /** Bumped on every change, so memoised query contexts can depend on it. */
  version: number;
  put: (uid: string, views: CrmRecordView[]) => void;
  clear: () => void;
}

export const useCrmLinkStore = create<CrmLinkState>((set) => ({
  uid: '',
  records: {},
  version: 0,
  put: (uid, views) =>
    set((s) => {
      const records = s.uid === uid ? { ...s.records } : {};
      for (const v of views) records[key(v.collection, v.id)] = v;
      return { uid, records, version: s.version + 1 };
    }),
  clear: () => set((s) => ({ uid: '', records: {}, version: s.version + 1 })),
}));

// Never keep one person's CRM records for the next person on this device.
if (typeof window !== 'undefined') {
  auth.onAuthStateChanged((user) => {
    const s = useCrmLinkStore.getState();
    if (!user || (s.uid && s.uid !== user.uid)) s.clear();
  });
}

export function getCrmRecord(collection: string, id: string): CrmRecordView | undefined {
  return useCrmLinkStore.getState().records[key(collection, id)];
}

export function useCrmRecord(collection: CrmCollection | null, id: string): CrmRecordView | undefined {
  return useCrmLinkStore((s) => (collection ? s.records[key(collection, id)] : undefined));
}

const queued = new Map<CrmCollection, Set<string>>();
const inFlight = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Ask for these records to be resolved (no-op for ones already cached or in flight). */
export function requestCrmRecords(collection: CrmCollection, ids: string[]) {
  const { records } = useCrmLinkStore.getState();
  for (const id of ids) {
    const k = key(collection, id);
    if (records[k] || inFlight.has(k)) continue;
    if (!queued.has(collection)) queued.set(collection, new Set());
    queued.get(collection)!.add(id);
  }
  if (!timer && queued.size) timer = setTimeout(flush, 30);
}

async function flush() {
  timer = null;
  const batches = [...queued.entries()];
  queued.clear();
  for (const [collection, set] of batches) {
    const ids = [...set];
    for (let i = 0; i < ids.length; i += MAX_RESOLVE_IDS) void resolveBatch(collection, ids.slice(i, i + MAX_RESOLVE_IDS));
  }
}

async function resolveBatch(collection: CrmCollection, ids: string[]) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  ids.forEach((id) => inFlight.add(key(collection, id)));
  try {
    const { records } = await wsRequest<{ records: CrmRecordView[] }>('/api/ws/crm/resolve', {
      method: 'POST',
      body: JSON.stringify({ collection, ids }),
    });
    if (auth.currentUser?.uid === uid) useCrmLinkStore.getState().put(uid, records);
  } catch {
    // Offline or not allowed: chips show "Loading…"/ids until the next attempt.
  } finally {
    ids.forEach((id) => inFlight.delete(key(collection, id)));
  }
}

export interface CrmSearchResult {
  records: Extract<CrmRecordView, { status: 'ok' }>[];
  scanned: number;
  truncated: boolean;
}

export async function searchCrmRecords(collection: CrmCollection, q: string, signal?: AbortSignal): Promise<CrmSearchResult> {
  const params = new URLSearchParams({ collection, q });
  const result = await wsRequest<CrmSearchResult>(`/api/ws/crm/search?${params}`, { signal });
  const uid = auth.currentUser?.uid;
  if (uid) useCrmLinkStore.getState().put(uid, result.records);
  return result;
}

/**
 * Resolve every crm_link id in these rows, so "Search within database", filters and sorts
 * can use labels for rows that aren't on screen (boards, long tables).
 */
export function useCrmLinkPrefetch(properties: Record<string, PropertyDef> | undefined, rows: RowRecord[]) {
  useEffect(() => {
    if (!properties) return;
    for (const prop of Object.values(properties)) {
      if (prop.type !== 'crm_link') continue;
      const collection = crmCollectionOf(prop);
      if (!collection) continue;
      const ids = new Set<string>();
      for (const r of rows) for (const id of asStringArray(r.properties?.[prop.id])) ids.add(id);
      if (ids.size) requestCrmRecords(collection, [...ids]);
    }
  }, [properties, rows]);
}
