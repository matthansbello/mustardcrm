/** Wire types for import / export / workspace templates (shared by routes and the client). */
import type { PageIcon } from './types';

export interface ImportProgress {
  done: number;
  total: number;
  message: string;
}

export interface ImportSummary {
  rootPageId: string;
  title: string;
  pages: number;
  databases: number;
  rows: number;
  images: number;
  skipped: string[];
  warnings: string[];
}

/** One NDJSON line of POST /api/ws/import. */
export type ImportEvent =
  | ({ type: 'progress' } & ImportProgress)
  | { type: 'done'; summary: ImportSummary }
  | { type: 'error'; error: string; code?: string };

/** ws_exports/{id}: a workspace export ZIP (server-only collection; admins list it through the API). */
export interface WorkspaceExportJob {
  id: string;
  workspaceId: string;
  status: 'running' | 'done' | 'failed';
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
  storagePath: string | null;
  bytes: number;
  pages: number;
  databases: number;
  error: string | null;
  /** Storage objects are deleted after this (and the job hidden). */
  expiresAt: string;
}

/** A page saved as a workspace template (listed in the template gallery). */
export interface WorkspaceTemplateSummary {
  id: string;
  title: string;
  icon: PageIcon | null;
  description: string;
  savedBy: string;
  savedAt: string;
  isDatabase: boolean;
  preview: string;
  canDelete: boolean;
}
