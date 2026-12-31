import 'server-only';
/**
 * Loading page content for a model. The only sanctioned way for an AI route to read a page:
 * it runs the AI access checks (view permission, inherited "AI excluded", teamspace switch)
 * before any text leaves Firestore / Storage.
 */
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { Page } from '@/lib/workspace/shared/types';
import { AI_BLOCK_MESSAGE } from '@/lib/workspace/core/ai';
import { renderPage } from '../google/pageRender';
import { appBaseUrl } from '../google/env';
import { wsBucket } from '../content';
import { HttpError, type WsContext } from '../context';
import type { AiGuard } from './guard';

export interface AiPageContent {
  page: Page;
  /** Title, row properties and the page body as plain text. */
  text: string;
  url: string;
}

async function loadPage(ctx: WsContext, pageId: string): Promise<Page> {
  const snap = await ctx.db.collection(COLLECTIONS.pages).doc(pageId).get();
  const page = snap.exists ? (snap.data() as Page) : null;
  if (!page || page.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Page not found.', 'not_found');
  return page;
}

/** One page's content, or an HttpError explaining why AI may not read it. */
export async function loadPageForAi(ctx: WsContext, guard: AiGuard, pageId: string): Promise<AiPageContent> {
  const page = await loadPage(ctx, pageId);
  const blocked = await guard.access.check(page);
  if (blocked) throw new HttpError(blocked === 'no_access' ? 404 : 403, AI_BLOCK_MESSAGE[blocked], `ai_${blocked}`);
  const rendered = await renderPage(ctx.db, wsBucket(ctx), page, appBaseUrl(), ctx.principals);
  return { page, text: rendered.text, url: rendered.url };
}

/** Checks a page (e.g. the one an editor action runs in) without reading its body. */
export async function assertAiAllowedOnPage(ctx: WsContext, guard: AiGuard, pageId: string): Promise<Page> {
  const page = await loadPage(ctx, pageId);
  const blocked = await guard.access.check(page);
  if (blocked) throw new HttpError(blocked === 'no_access' ? 404 : 403, AI_BLOCK_MESSAGE[blocked], `ai_${blocked}`);
  return page;
}

/** Several pages; ones the caller may not send are skipped silently (search / Q&A post-filter). */
export async function loadPagesForAi(ctx: WsContext, guard: AiGuard, pageIds: string[], max = 20): Promise<AiPageContent[]> {
  const ids = [...new Set(pageIds)].slice(0, max);
  if (!ids.length) return [];
  const snaps = await ctx.db.getAll(...ids.map((id) => ctx.db.collection(COLLECTIONS.pages).doc(id)));
  const out: AiPageContent[] = [];
  for (const snap of snaps) {
    const page = snap.exists ? (snap.data() as Page) : null;
    if (!page || page.workspaceId !== ctx.workspaceId) continue;
    if (await guard.access.check(page)) continue;
    const rendered = await renderPage(ctx.db, wsBucket(ctx), page, appBaseUrl(), ctx.principals);
    out.push({ page, text: rendered.text, url: rendered.url });
  }
  return out;
}
