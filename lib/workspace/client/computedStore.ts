'use client';

import { create } from 'zustand';
import type { PropertyDef, RowRecord } from '@/lib/workspace/shared/types';
import type { RelatedState } from './related';

/**
 * What cells need to render computed and linked properties, filled by useDatabaseData:
 * - `resultDefs`: rollup property id → the definition its result renders as (number, date…)
 * - `rowsByDatabase`: rows of related databases (relation pickers), by database id
 * - `rowTitles`: page id → title/icon of any loaded row (relation chips)
 * Property ids are random per database, so one shared map is fine.
 */
interface ComputedState {
  resultDefs: Record<string, PropertyDef>;
  rowsByDatabase: Record<string, { rows: RowRecord[]; denied: boolean; title: string; containerPageId: string | null }>;
  rowTitles: Record<string, { title: string; databaseId: string }>;
  publish: (input: {
    resultDefs: Record<string, PropertyDef>;
    related: Map<string, RelatedState>;
    self: { databaseId: string; title: string; containerPageId: string; rows: RowRecord[] };
  }) => void;
}

export const useComputedStore = create<ComputedState>((set) => ({
  resultDefs: {},
  rowsByDatabase: {},
  rowTitles: {},
  publish: ({ resultDefs, related, self }) =>
    set((s) => {
      const rowsByDatabase = { ...s.rowsByDatabase };
      const rowTitles = { ...s.rowTitles };
      const add = (databaseId: string, title: string, containerPageId: string | null, rows: RowRecord[], denied: boolean) => {
        rowsByDatabase[databaseId] = { rows, denied, title, containerPageId };
        for (const r of rows) rowTitles[r.id] = { title: r.title, databaseId };
      };
      for (const [id, r] of related) add(id, r.database?.title || 'Untitled database', r.container?.id ?? null, r.rows, r.denied);
      add(self.databaseId, self.title || 'Untitled database', self.containerPageId, self.rows, false);
      return { resultDefs: { ...s.resultDefs, ...resultDefs }, rowsByDatabase, rowTitles };
    }),
}));
