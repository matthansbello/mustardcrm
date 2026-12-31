'use client';

import { create } from 'zustand';
import type { FormulaResult } from '@/lib/workspace/shared/formula';
import type { RowRecord } from '@/lib/workspace/shared/types';

/**
 * Formula results for cells and the formula editor, filled by useDatabaseData (Phase 4):
 * - `results`: formula property id → row id → raw result (FormulaValue or error)
 * - `problems`: formula property id → error that affects every row (syntax, type, cycle)
 * - `rowsByDatabase`: rows with rollups computed (before formulas), for the editor's preview
 * Property ids are random per database, so one shared map is fine.
 */
interface FormulaState {
  results: Record<string, Map<string, FormulaResult>>;
  problems: Record<string, string>;
  rowsByDatabase: Record<string, RowRecord[]>;
  publish: (input: {
    databaseId: string;
    formulaIds: string[];
    rows: RowRecord[];
    results: Map<string, Record<string, FormulaResult>>;
    problems: Record<string, string>;
  }) => void;
}

export const useFormulaStore = create<FormulaState>((set) => ({
  results: {},
  problems: {},
  rowsByDatabase: {},
  publish: ({ databaseId, formulaIds, rows, results, problems }) =>
    set((s) => {
      const byProp: Record<string, Map<string, FormulaResult>> = {};
      for (const id of formulaIds) byProp[id] = new Map();
      for (const [rowId, perRow] of results) {
        for (const id of formulaIds) {
          const r = perRow[id];
          if (r) byProp[id].set(rowId, r);
        }
      }
      const nextProblems = { ...s.problems };
      for (const id of formulaIds) delete nextProblems[id];
      return {
        results: { ...s.results, ...byProp },
        problems: { ...nextProblems, ...problems },
        rowsByDatabase: { ...s.rowsByDatabase, [databaseId]: rows },
      };
    }),
}));

/** Result of one formula for one row (undefined until evaluated). */
export function useFormulaResult(propertyId: string, rowId: string): FormulaResult | undefined {
  return useFormulaStore((s) => s.results[propertyId]?.get(rowId));
}
