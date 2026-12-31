import 'server-only';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { canView, effectiveRole } from '@/lib/workspace/shared/permissions';
import type { Page, PageIcon } from '@/lib/workspace/shared/types';
import type { WsContext } from './context';

export interface SearchHit {
  id: string;
  title: string;
  icon: PageIcon | null;
  path: string[];
  snippet: string;
  databaseId: string | null;
  isDatabaseContainer: boolean;
  archived: boolean;
  lastEditedAt: string;
}

const FIELDS = [
  'id',
  'title',
  'icon',
  'plainTextPreview',
  'ancestorIds',
  'databaseId',
  'isDatabaseContainer',
  'archivedAt',
  'workspaceTemplateId',
  'deletedAt',
  'lastEditedAt',
  'acl',
] as const;

/** Per-instance cache of the caller's readable pages, so typing in quick find stays fast. */
const cache = new Map<string, { at: number; pages: Page[] }>();
const CACHE_MS = 20_000;

async function readablePages(ctx: WsContext): Promise<Page[]> {
  const key = `${ctx.workspaceId}:${ctx.principals.join(',')}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.pages;

  const byId = new Map<string, Page>();
  await Promise.all(
    ctx.principals.map(async (principal) => {
      const snap = await ctx.db
        .collection(COLLECTIONS.pages)
        .where('workspaceId', '==', ctx.workspaceId)
        .where('aclReaders', 'array-contains', principal)
        .orderBy('lastEditedAt', 'desc')
        .limit(2000)
        .select(...FIELDS)
        .get();
      snap.docs.forEach((d) => byId.set(d.id, { ...(d.data() as Page), id: d.id }));
    })
  );
  const pages = [...byId.values()];
  cache.set(key, { at: Date.now(), pages });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return pages;
}

/**
 * Title + preview search over everything the caller can read (ACL-filtered on the server).
 * Full-text search through Typesense is pending (docs/open-questions.md #5).
 */
export async function searchPages(
  ctx: WsContext,
  query: string,
  opts: { includeArchived?: boolean; limit?: number } = {}
): Promise<SearchHit[]> {
  const q = query.trim().toLowerCase();
  const pages = (await readablePages(ctx)).filter(
    (p) => !p.deletedAt && !p.workspaceTemplateId && (opts.includeArchived || !p.archivedAt) && canView(p, ctx.principals)
  );
  const titles = new Map(pages.map((p) => [p.id, p.title || 'Untitled'] as const));

  const scored: { page: Page; score: number; snippet: string }[] = [];
  for (const page of pages) {
    const title = (page.title || '').toLowerCase();
    const text = (page.plainTextPreview || '').toLowerCase();
    let score = 0;
    let snippet = '';
    if (!q) score = 1;
    else if (title === q) score = 100;
    else if (title.startsWith(q)) score = 80;
    else if (title.split(/\s+/).some((w) => w.startsWith(q))) score = 60;
    else if (title.includes(q)) score = 50;
    const at = q ? text.indexOf(q) : -1;
    if (at >= 0) {
      score = Math.max(score, 20);
      const start = Math.max(0, at - 40);
      snippet = (start > 0 ? '…' : '') + page.plainTextPreview.slice(start, at + q.length + 80).trim();
    }
    if (score > 0) scored.push({ page, score, snippet });
  }

  scored.sort((a, b) => b.score - a.score || (b.page.lastEditedAt || '').localeCompare(a.page.lastEditedAt || ''));
  return scored.slice(0, opts.limit ?? 20).map(({ page, snippet }) => ({
    id: page.id,
    title: page.title || 'Untitled',
    icon: page.icon ?? null,
    path: (page.ancestorIds || []).map((id) => titles.get(id)).filter((t): t is string => !!t),
    snippet,
    databaseId: page.databaseId ?? null,
    isDatabaseContainer: !!page.isDatabaseContainer,
    archived: !!page.archivedAt,
    lastEditedAt: page.lastEditedAt,
  }));
}

/** Pages that link to `pageId` and that the caller can see ("Linked from"). */
export async function backlinks(ctx: WsContext, pageId: string) {
  const snap = await ctx.db
    .collection(COLLECTIONS.pages)
    .where('linkedPageIds', 'array-contains', pageId)
    .limit(200)
    .get();
  return snap.docs
    .map((d) => d.data() as Page)
    .filter((p) => p.workspaceId === ctx.workspaceId && !p.deletedAt && canView(p, ctx.principals) && p.id !== pageId)
    .map((p) => ({ id: p.id, title: p.title || 'Untitled', icon: p.icon ?? null }));
}

export interface TrashItem {
  id: string;
  title: string;
  icon: PageIcon | null;
  path: string[];
  databaseId: string | null;
  isDatabaseContainer: boolean;
  deletedAt: string;
  canPurge: boolean;
}

/**
 * Pages the caller deleted or can see in the trash: only the page each deletion started
 * from (its descendants come back with it), newest first. Includes database rows, which
 * the sidebar store doesn't hold.
 */
export async function listTrash(ctx: WsContext): Promise<TrashItem[]> {
  const snap = await ctx.db
    .collection(COLLECTIONS.pages)
    .where('workspaceId', '==', ctx.workspaceId)
    .where('deletedAt', '!=', null)
    .orderBy('deletedAt', 'desc')
    .limit(1000)
    .select('title', 'icon', 'ancestorIds', 'databaseId', 'isDatabaseContainer', 'deletedAt', 'deletedWithId', 'acl')
    .get();
  const pages = snap.docs.map((d) => ({ ...(d.data() as Page), id: d.id }));
  const isAdmin = ctx.member?.role === 'owner' || ctx.member?.role === 'admin';
  // Path labels only come from pages the caller may see; anything else shows as '…'.
  const titles = new Map(pages.filter((p) => isAdmin || canView(p, ctx.principals)).map((p) => [p.id, p.title || 'Untitled'] as const));
  return pages
    .filter((p) => (!p.deletedWithId || p.deletedWithId === p.id) && (isAdmin || canView(p, ctx.principals)))
    .map((p) => ({
      id: p.id,
      title: p.title,
      icon: p.icon ?? null,
      path: p.ancestorIds.map((id) => titles.get(id) || '…'),
      databaseId: p.databaseId,
      isDatabaseContainer: !!p.isDatabaseContainer,
      deletedAt: p.deletedAt as string,
      canPurge: isAdmin || effectiveRole(p.acl, ctx.principals) === 'full_access',
    }));
}

export interface ArchivedItem {
  id: string;
  title: string;
  icon: PageIcon | null;
  path: string[];
  databaseId: string | null;
  isDatabaseContainer: boolean;
  archivedAt: string;
  canUnarchive: boolean;
}

/**
 * Archived pages and rows the caller can see (Phase 4 archive list), newest first. Archived
 * pages stay readable by link; this is where they can be browsed and unarchived.
 */
export async function listArchived(ctx: WsContext): Promise<ArchivedItem[]> {
  const pages = (await readablePages(ctx)).filter((p) => !p.deletedAt && !p.workspaceTemplateId && canView(p, ctx.principals));
  const titles = new Map(pages.map((p) => [p.id, p.title || 'Untitled'] as const));
  return pages
    .filter((p) => !!p.archivedAt)
    .sort((a, b) => String(b.archivedAt).localeCompare(String(a.archivedAt)))
    .slice(0, 500)
    .map((p) => {
      const role = effectiveRole(p.acl, ctx.principals);
      return {
        id: p.id,
        title: p.title || 'Untitled',
        icon: p.icon ?? null,
        path: (p.ancestorIds || []).map((id) => titles.get(id) || '…'),
        databaseId: p.databaseId ?? null,
        isDatabaseContainer: !!p.isDatabaseContainer,
        archivedAt: p.archivedAt as string,
        canUnarchive: role === 'can_edit' || role === 'full_access',
      };
    });
}
