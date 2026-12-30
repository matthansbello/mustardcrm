'use client';

import { useMemo } from 'react';
import { canEdit } from '@/lib/workspace/shared/permissions';
import { makeContext, type QueryContext } from '@/lib/workspace/shared/query';
import type { Database, DatabaseView, Page, RowRecord } from '@/lib/workspace/shared/types';
import { rowQueryToken, useDatabase, usePageDoc, useRows, useViews } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';

export interface DatabaseData {
  database: Database | null;
  container: Page | null;
  views: DatabaseView[];
  rows: RowRecord[];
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

  const ctx = useMemo(
    () =>
      makeContext({
        currentUserId: uid,
        timezone: timezone || undefined,
        userName: (id: string) => members.find((m) => m.uid === id)?.displayName || id,
      }),
    [uid, timezone, members]
  );

  const rowPages = useMemo(() => (rows.data || []).filter((p) => !p.isTemplate), [rows.data]);
  const templates = useMemo(() => (rows.data || []).filter((p) => p.isTemplate).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1)), [rows.data]);
  const pagesById = useMemo(() => new Map(rowPages.map((p) => [p.id, p] as const)), [rowPages]);
  const records = useMemo(() => rowPages.map(toRowRecord), [rowPages]);

  return {
    database: db.data,
    container: container.data,
    views: views.data || [],
    rows: records,
    pagesById,
    templates,
    ctx,
    editable: !!container.data && canEdit(container.data, principals) && !container.data.deletedAt && !container.data.locked,
    loading: db.loading || (!!db.data && (container.loading || views.loading || (!!token && rows.loading))),
    error: db.error || container.error || views.error || rows.error,
  };
}
