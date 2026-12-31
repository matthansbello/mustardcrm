'use client';
/**
 * Temporary filters from smart search (notionprd.md §9.2.7): "Open with this filter" shows a
 * database with the AI's filter and sorts applied on top of the current view, without saving
 * anything to the view. Cleared from the banner, or when the session ends.
 */
import { create } from 'zustand';
import type { FilterGroup, SortSpec } from '@/lib/workspace/shared/types';

export interface AiTempFilter {
  query: string;
  summary: string;
  filter: FilterGroup;
  sorts: SortSpec[];
}

interface State {
  byDatabase: Record<string, AiTempFilter>;
  set: (databaseId: string, f: AiTempFilter) => void;
  clear: (databaseId: string) => void;
}

export const useAiTempFilterStore = create<State>((set) => ({
  byDatabase: {},
  set: (databaseId, f) => set((s) => ({ byDatabase: { ...s.byDatabase, [databaseId]: f } })),
  clear: (databaseId) =>
    set((s) => {
      const next = { ...s.byDatabase };
      delete next[databaseId];
      return { byDatabase: next };
    }),
}));

/** The view's filter AND the temporary one (both must match); temporary sorts take precedence. */
export function combineWithTempFilter(viewFilter: FilterGroup | null, viewSorts: SortSpec[], temp: AiTempFilter | undefined): { filter: FilterGroup | null; sorts: SortSpec[] } {
  if (!temp) return { filter: viewFilter, sorts: viewSorts };
  const filter: FilterGroup = viewFilter && viewFilter.children.length ? { kind: 'group', id: 'ai-temp-root', conjunction: 'and', children: [viewFilter, temp.filter] } : temp.filter;
  return { filter, sorts: temp.sorts.length ? temp.sorts : viewSorts };
}
