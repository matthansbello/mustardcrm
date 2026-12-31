'use client';

import { create } from 'zustand';
import { auth } from '@/lib/firebase/client';
import type { ImportEvent, ImportSummary, WorkspaceExportJob, WorkspaceTemplateSummary } from '@/lib/workspace/shared/importExport';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { Page, PageIcon } from '@/lib/workspace/shared/types';
import { ApiError, wsRequest } from './api';

async function bearer(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new ApiError('Sign in to continue.', 401, 'unauthenticated');
  return `Bearer ${await user.getIdToken()}`;
}

async function failure(res: Response, fallback: string): Promise<never> {
  const data = await res.json().catch(() => ({}));
  throw new ApiError(data.error || fallback, res.status, data.code);
}

/** Save text as a file download. */
export function downloadText(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function filenameFrom(res: Response, fallback: string): string {
  const cd = res.headers.get('Content-Disposition') || '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      // fall through
    }
  }
  return /filename="([^"]+)"/i.exec(cd)?.[1] || fallback;
}

export type ArchivedItem = {
  id: string;
  title: string;
  icon: PageIcon | null;
  path: string[];
  databaseId: string | null;
  isDatabaseContainer: boolean;
  archivedAt: string;
  canUnarchive: boolean;
};

export const importExportApi = {
  /**
   * Upload a .md / .csv / .zip and follow the import's NDJSON progress stream.
   * Resolves with the summary; rejects with the server's message.
   */
  importFile: async (file: File, parent: Exclude<ParentRef, { type: 'database' }>, onProgress: (e: Extract<ImportEvent, { type: 'progress' }>) => void): Promise<ImportSummary> => {
    const form = new FormData();
    form.append('file', file);
    form.append('parent', JSON.stringify(parent));
    const res = await fetch('/api/ws/import', { method: 'POST', headers: { Authorization: await bearer() }, body: form });
    if (!res.ok || !res.body) return failure(res, `Import failed (${res.status}).`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let summary: ImportSummary | null = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const event = JSON.parse(line) as ImportEvent;
        if (event.type === 'progress') onProgress(event);
        else if (event.type === 'done') summary = event.summary;
        else throw new ApiError(event.error, 500, event.code);
      }
      if (done) break;
    }
    if (!summary) throw new ApiError('The import stopped before it finished. Check the page tree and try again.', 500);
    return summary;
  },

  /** Page export: Markdown or print-ready HTML (text + suggested file name). */
  exportPage: async (pageId: string, format: 'md' | 'html' | 'pdf'): Promise<{ text: string; filename: string }> => {
    const res = await fetch(`/api/ws/pages/${encodeURIComponent(pageId)}/export?format=${format}`, { headers: { Authorization: await bearer() }, cache: 'no-store' });
    if (!res.ok) return failure(res, 'Could not export the page.');
    return { text: await res.text(), filename: filenameFrom(res, format === 'md' ? 'page.md' : 'page.html') };
  },

  listExports: () => wsRequest<{ exports: WorkspaceExportJob[] }>('/api/ws/exports'),
  runExport: () => wsRequest<{ export: WorkspaceExportJob }>('/api/ws/exports', { method: 'POST', body: '{}' }),
  exportUrl: (exportId: string) => wsRequest<{ url: string }>(`/api/ws/exports/${encodeURIComponent(exportId)}`),

  listTemplates: () => wsRequest<{ templates: WorkspaceTemplateSummary[] }>('/api/ws/workspace-templates'),
  saveTemplate: (pageId: string, description: string) =>
    wsRequest<{ template: { id: string; title: string } }>('/api/ws/workspace-templates', { method: 'POST', body: JSON.stringify({ pageId, description }) }),
  useTemplate: (templateId: string, parent: Exclude<ParentRef, { type: 'database' }>) =>
    wsRequest<{ page: Page }>(`/api/ws/workspace-templates/${encodeURIComponent(templateId)}`, { method: 'POST', body: JSON.stringify({ parent }) }),
  deleteTemplate: (templateId: string) => wsRequest<{ deleted: number }>(`/api/ws/workspace-templates/${encodeURIComponent(templateId)}`, { method: 'DELETE' }),

  archived: () => wsRequest<{ items: ArchivedItem[] }>('/api/ws/archive'),
};

/**
 * Page-level overlays opened from the page "…" menu (which unmounts when it closes):
 * presentation mode and the save-as-template dialog. PageOverlays renders them.
 */
export const usePageOverlays = create<{
  present: string | null;
  saveTemplate: string | null;
  open: (kind: 'present' | 'saveTemplate', pageId: string) => void;
  close: () => void;
}>((set) => ({
  present: null,
  saveTemplate: null,
  open: (kind, pageId) => set(kind === 'present' ? { present: pageId, saveTemplate: null } : { saveTemplate: pageId, present: null }),
  close: () => set({ present: null, saveTemplate: null }),
}));
