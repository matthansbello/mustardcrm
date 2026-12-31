'use client';

import { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDoc, onSnapshot, query, where, type Unsubscribe } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { withCachedFormulas } from '@/lib/workspace/shared/formula/apply';
import type { RelatedData, RelatedDatabase } from '@/lib/workspace/shared/relations';
import type { Database, Page, Principal, PropertyDef, RowRecord } from '@/lib/workspace/shared/types';
import { rowQueryToken } from './hooks';
import { useWorkspaceStore } from './store';

/** What the client knows about a related database. */
export interface RelatedState {
  database: Database | null;
  container: Page | null;
  rows: RowRecord[];
  /** The viewer can't read the related database (its rows show as "No access"). */
  denied: boolean;
  loading: boolean;
}

function toRecord(page: Page): RowRecord {
  return {
    id: page.id,
    title: page.title,
    // Rollups over a related database's formulas read the server-cached values.
    properties: withCachedFormulas(page.properties, page.computed),
    createdAt: page.createdAt,
    createdBy: page.createdBy,
    lastEditedAt: page.lastEditedAt,
    lastEditedBy: page.lastEditedBy,
    rowNumber: page.rowNumber,
    sortKey: page.sortKey,
  };
}

/**
 * Live rows of every database in `databaseIds` (relation targets), for relation cells and
 * rollups. Each database is read with the same rule-provable query as its own views use, so
 * a database the viewer can't open simply reports `denied`.
 */
export function useRelatedDatabases(databaseIds: string[]): Map<string, RelatedState> {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id);
  const principals = useWorkspaceStore((s) => s.principals);
  const key = [...new Set(databaseIds)].sort().join(',');
  const [state, setState] = useState<Map<string, RelatedState>>(new Map());

  useEffect(() => {
    if (!workspaceId || !key) {
      setState(new Map());
      return;
    }
    const ids = key.split(',');
    const unsubs: Unsubscribe[] = [];
    const current = new Map<string, RelatedState>(ids.map((id) => [id, { database: null, container: null, rows: [], denied: false, loading: true }]));
    const publish = () => setState(new Map(current));
    const patch = (id: string, p: Partial<RelatedState>) => {
      current.set(id, { ...current.get(id)!, ...p });
      publish();
    };

    for (const id of ids) {
      let rowsUnsub: Unsubscribe | null = null;
      let containerUnsub: Unsubscribe | null = null;
      unsubs.push(() => {
        rowsUnsub?.();
        containerUnsub?.();
      });
      unsubs.push(
        onSnapshot(
          doc(db, COLLECTIONS.databases, id),
          (snap) => {
            const database = snap.exists() ? (snap.data() as Database) : null;
            patch(id, { database, loading: !!database, denied: false });
            if (!database || containerUnsub) return;
            containerUnsub = onSnapshot(
              doc(db, COLLECTIONS.pages, database.containerPageId),
              (pageSnap) => {
                const container = pageSnap.exists() ? ({ ...(pageSnap.data() as Page), id: pageSnap.id }) : null;
                patch(id, { container });
                const token: Principal | null = rowQueryToken(container, principals);
                rowsUnsub?.();
                rowsUnsub = null;
                if (!token || !container || container.deletedAt) {
                  patch(id, { rows: [], loading: false, denied: !token });
                  return;
                }
                rowsUnsub = onSnapshot(
                  query(
                    collection(db, COLLECTIONS.pages),
                    where('workspaceId', '==', workspaceId),
                    where('databaseId', '==', id),
                    where('deletedAt', '==', null),
                    where('aclReaders', 'array-contains', token)
                  ),
                  (rowsSnap) =>
                    patch(id, {
                      rows: rowsSnap.docs
                        .map((d) => ({ ...(d.data() as Page), id: d.id }))
                        .filter((p) => !p.isTemplate)
                        .map(toRecord),
                      loading: false,
                    }),
                  () => patch(id, { rows: [], loading: false, denied: true })
                );
              },
              () => patch(id, { denied: true, loading: false })
            );
          },
          () => patch(id, { denied: true, loading: false })
        )
      );
    }
    return () => unsubs.forEach((u) => u());
    // principals change rarely (teamspace joins); re-subscribing then is fine.
  }, [workspaceId, key, principals]);

  return state;
}

/** Related databases in the shape the rollup engine wants, the database itself included. */
export function useRelatedData(self: { database: Database | null; rows: RowRecord[] }, others: Map<string, RelatedState>): RelatedData {
  return useMemo(() => {
    const out: RelatedData = new Map();
    for (const [id, s] of others) {
      if (!s.database) continue;
      const entry: RelatedDatabase = { schema: s.database.properties, titlePropertyId: s.database.titlePropertyId, rowsById: new Map(s.rows.map((r) => [r.id, r])) };
      out.set(id, entry);
    }
    if (self.database) {
      out.set(self.database.id, {
        schema: self.database.properties,
        titlePropertyId: self.database.titlePropertyId,
        rowsById: new Map(self.rows.map((r) => [r.id, r])),
      });
    }
    return out;
  }, [self.database, self.rows, others]);
}

/** One-off read of a database's schema (rollup settings); null when it can't be read. */
export async function loadDatabaseSchema(databaseId: string): Promise<Record<string, PropertyDef> | null> {
  try {
    const snap = await getDoc(doc(db, COLLECTIONS.databases, databaseId));
    return snap.exists() ? (snap.data() as Database).properties : null;
  } catch {
    return null;
  }
}
