import type { FilterGroup, RowRecord, SortSpec } from '../types';
import type { QueryContext, Schema } from './context';
import { filterRows } from './filter';
import { matchesSearch } from './search';
import { sortRows } from './sort';

export interface QueryInput {
  rows: RowRecord[];
  schema: Schema;
  filter?: FilterGroup | null;
  sorts?: SortSpec[] | null;
  search?: string | null;
  ctx: QueryContext;
}

/** search → filter → sort. Returns a new array; the input is not mutated. */
export function runQuery({ rows, schema, filter, sorts, search, ctx }: QueryInput): RowRecord[] {
  const searched = search && search.trim() ? rows.filter((row) => matchesSearch(row, search, schema, ctx)) : rows;
  const filtered = filterRows(searched, filter, schema, ctx);
  return sortRows(filtered, sorts, schema, ctx);
}
