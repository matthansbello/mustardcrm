'use client';

import { useEffect, useMemo } from 'react';
import { canEdit } from '@/lib/workspace/shared/permissions';
import { makeContext, type QueryContext, type Schema } from '@/lib/workspace/shared/query';
import { applyRollups, relatedDatabaseIds, type RelatedData } from '@/lib/workspace/shared/relations';
import { useComputedStore } from '@/lib/workspace/client/computedStore';
import { useRelatedData, useRelatedDatabases } from '@/lib/workspace/client/related';
import type { Database, DatabaseView, Page, RowRecord } from '@/lib/workspace/shared/types';
import { rowQueryToken, useDatabase, usePageDoc, useRows, useViews } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';

export interface DatabaseData {
  database: Database | null;
  container: Page | null;
  views: DatabaseView[];
  /** Rows with rollups computed into `properties` (Phase 3). */
  rows: RowRecord[];
  /**
   * Schema for the query engine: the database's properties with each rollup replaced by the
   * definition of its result (number, date…). Pass this — not `database.properties` — to
   * runQuery / groupRows / calculate. Never save it back to the database.
   */
  querySchema: Schema;
  /** Related databases' rows (relations, rollups), this database included. */
  related: RelatedData;
  /** Row id → full page, for the peek and for ordering writes (rows only, not templates). */
  pagesById: Map<string, Page>;
  /** Row templates of this database (Phase 3), in sort order. */
  templates: Page[];
  ctx: QueryContext;
  editable: boolean;
  loading: boolean;
  error: string | null;
}

export function toRowRecord(page: Page): RowRecord {
  return {
    id: page.id,
    title: page.title,
    properties: page.properties || {},
    createdAt: page.createdAt,
    createdBy: page.createdBy,
    lastEditedAt: page.lastEditedAt,
    lastEditedBy: page.lastEditedBy,
    rowNumber: page.rowNumber,
    sortKey: page.sortKey,
  };
}

export function useDatabaseData(databaseId: string): DatabaseData {
  const principals = useWorkspaceStore((s) => s.principals);
  const members = useWorkspaceStore((s) => s.members);
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const timezone = useWorkspaceStore((s) => s.workspace?.settings?.timezone);

  const db = useDatabase(databaseId);
  const container = usePageDoc(db.data?.containerPageId);
  const views = useViews(databaseId, db.data?.containerPageId);
  const token = rowQueryToken(container.data, principals);
  const rows = useRows(databaseId, token);

  const otherIds = useMemo(
    () => (db.data ? relatedDatabaseIds(db.data.properties).filter((id) => id !== databaseId) : []),
    [db.data, databaseId]
  );
  const relatedStates = useRelatedDatabases(otherIds);

  const rowPages = useMemo(() => (rows.data || []).filter((p) => !p.isTemplate), [rows.data]);
  const templates = useMemo(() => (rows.data || []).filter((p) => p.isTemplate).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1)), [rows.data]);
  const pagesById = useMemo(() => new Map(rowPages.map((p) => [p.id, p] as const)), [rowPages]);
  const baseRecords = useMemo(() => rowPages.map(toRowRecord), [rowPages]);
  const related = useRelatedData({ database: db.data, rows: baseRecords }, relatedStates);

  const ctx = useMemo(() => {
    const titles = new Map<string, string>();
    for (const r of related.values()) for (const row of r.rowsById.values()) titles.set(row.id, row.title || 'Untitled');
    return makeContext({
      currentUserId: uid,
      timezone: timezone || undefined,
      userName: (id: string) => members.find((m) => m.uid === id)?.displayName || id,
      pageTitle: (id: string) => titles.get(id),
    });
  }, [uid, timezone, members, related]);

  const computed = useMemo(
    () => (db.data ? applyRollups(baseRecords, db.data.properties, related, ctx) : { rows: baseRecords, schema: {} as Schema }),
    [db.data, baseRecords, related, ctx]
  );
  const records = computed.rows;

  // Cells render rollups and relation chips from this shared store.
  const publish = useComputedStore((s) => s.publish);
  useEffect(() => {
    if (!db.data) return;
    const resultDefs = Object.fromEntries(
      Object.values(db.data.properties)
        .filter((p) => p.type === 'rollup')
        .map((p) => [p.id, computed.schema[p.id]])
    );
    publish({
      resultDefs,
      related: relatedStates,
      self: { databaseId, title: db.data.title, containerPageId: db.data.containerPageId, rows: baseRecords },
    });
  }, [db.data, computed.schema, relatedStates, baseRecords, databaseId, publish]);

  return {
    database: db.data,
    container: container.data,
    views: views.data || [],
    rows: records,
    querySchema: computed.schema,
    related,
    pagesById,
    templates,
    ctx,
    editable: !!container.data && canEdit(container.data, principals) && !container.data.deletedAt && !container.data.locked,
    loading: db.loading || (!!db.data && (container.loading || views.loading || (!!token && rows.loading))),
    error: db.error || container.error || views.error || rows.error,
  };
}
