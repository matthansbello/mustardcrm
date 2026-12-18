'use client';

import { auth } from '@/lib/firebase/client';
import type { CreatePageInput, CreateRowsInput, PageActionInput } from '@/lib/workspace/shared/schemas';
import type { Database, DatabaseView, Page, PageIcon, Teamspace, Workspace, WorkspaceMember } from '@/lib/workspace/shared/types';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message);
  }
}

async function authHeader(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) throw new ApiError('Sign in to continue.', 401, 'unauthenticated');
  return { Authorization: `Bearer ${await user.getIdToken()}` };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(await authHeader()), ...init.headers },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.code);
  }
  return (await res.json()) as T;
}

export interface BootstrapResult {
  workspace: Workspace;
  member: WorkspaceMember;
  teamspaces: Teamspace[];
}

export const wsApi = {
  bootstrap: () => request<BootstrapResult>('/api/ws/bootstrap', { method: 'POST', body: '{}' }),

  createPage: (input: CreatePageInput) =>
    request<{ page: Page | null; database: Database | null; view: DatabaseView | null }>('/api/ws/pages', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  pageAction: <T = { ok?: boolean; page?: Page; deleted?: number }>(pageId: string, input: PageActionInput) =>
    request<T>(`/api/ws/pages/${encodeURIComponent(pageId)}`, { method: 'POST', body: JSON.stringify(input) }),

  createRows: (databaseId: string, input: CreateRowsInput) =>
    request<{ created: number; ids: string[] }>(`/api/ws/databases/${encodeURIComponent(databaseId)}/rows`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  search: (q: string, includeArchived = false) =>
    request<{
      hits: {
        id: string;
        title: string;
        icon: PageIcon | null;
        path: string[];
        snippet: string;
        databaseId: string | null;
        isDatabaseContainer: boolean;
        archived: boolean;
        lastEditedAt: string;
      }[];
    }>(`/api/ws/search?q=${encodeURIComponent(q)}${includeArchived ? '&archived=1' : ''}`),

  trash: () =>
    request<{
      items: {
        id: string;
        title: string;
        icon: PageIcon | null;
        path: string[];
        databaseId: string | null;
        isDatabaseContainer: boolean;
        deletedAt: string;
        canPurge: boolean;
      }[];
    }>('/api/ws/trash'),

  backlinks: (pageId: string) =>
    request<{ pages: { id: string; title: string; icon: PageIcon | null }[] }>(`/api/ws/backlinks/${encodeURIComponent(pageId)}`),

  /** Merged Yjs state of a page (empty when it has no content yet). */
  getContent: async (pageId: string): Promise<Uint8Array> => {
    const res = await fetch(`/api/ws/pages/${encodeURIComponent(pageId)}/content`, { headers: await authHeader(), cache: 'no-store' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(data.error || 'Could not load the page content.', res.status, data.code);
    }
    return new Uint8Array(await res.arrayBuffer());
  },

  /** Send a Yjs update; returns the merged state from the server. */
  putContent: async (pageId: string, update: Uint8Array): Promise<Uint8Array> => {
    const res = await fetch(`/api/ws/pages/${encodeURIComponent(pageId)}/content`, {
      method: 'PUT',
      headers: { ...(await authHeader()), 'Content-Type': 'application/octet-stream' },
      body: update as BodyInit,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(data.error || 'Could not save your changes.', res.status, data.code);
    }
    return new Uint8Array(await res.arrayBuffer());
  },
};
