import 'server-only';
import { readSnapshot } from '@/lib/workspace/core/snapshot';
import { recordAudit } from '@/lib/workspace/core/records';
import { APP_NAME, COLLECTIONS } from '@/lib/workspace/shared/config';
import { blocksToMarkdown, escapeText, stateToMdBlocks, type MdBlock } from '@/lib/workspace/shared/markdown';
import { canView } from '@/lib/workspace/shared/permissions';
import type { Database, Page } from '@/lib/workspace/shared/types';
import { wsBucket } from './content';
import { HttpError, type WsContext } from './context';
import { rowUrl } from './google/calendarSync';
import { escapeHtml } from './google/blocks';
import { appBaseUrl } from './google/env';
import { propertyLines, renderPage } from './google/pageRender';
import { assertCanView, loadPage } from './pages';

/**
 * Single-page exports (notionprd.md §9.3): Markdown (blocks → Markdown, the inverse of the
 * importer) and a standalone, print-optimised HTML document (the Drive / email renderer),
 * which the browser also uses for "Save as PDF" through window.print().
 *
 * Server-side PDF rendering (Puppeteer on Cloud Run) is not deployed; see the report /
 * open questions. Exports are recorded in the audit log.
 */

export function safeFileName(title: string, ext: string): string {
  const base = (title || 'Untitled').replace(/[\\/:*?"<>|#%\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Untitled';
  return `${base}.${ext}`;
}

export const contentDisposition = (filename: string) =>
  `attachment; filename="${filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`;

function collectRefs(blocks: MdBlock[], pages: Set<string>, databases: Set<string>) {
  for (const b of blocks) {
    if (b.type === 'pageLink' && b.props?.pageId) pages.add(String(b.props.pageId));
    if (b.type === 'database' && b.props?.databaseId) databases.add(String(b.props.databaseId));
    for (const r of b.content || []) if (r.type === 'mention' && r.kind === 'page' && r.id) pages.add(r.id);
    if (b.children) collectRefs(b.children, pages, databases);
  }
}

/** Page → Markdown: `# Title`, row properties as `Name: value` lines, then the content. */
export async function pageToMarkdown(ctx: WsContext, page: Page): Promise<string> {
  const { state } = await readSnapshot(wsBucket(ctx), page.id);
  const blocks = stateToMdBlocks(state);
  const pageIds = new Set<string>();
  const databaseIds = new Set<string>();
  collectRefs(blocks, pageIds, databaseIds);

  const titles = new Map<string, string>();
  const ids = [...pageIds].slice(0, 300);
  if (ids.length) {
    const snaps = await ctx.db.getAll(...ids.map((id) => ctx.db.collection(COLLECTIONS.pages).doc(id)));
    for (const s of snaps) {
      const p = s.data() as Page | undefined;
      // Only titles the caller may see; other links read "Linked page".
      if (p && p.workspaceId === ctx.workspaceId && canView(p, ctx.principals)) titles.set(s.id, p.title || 'Untitled');
    }
  }
  const dbTitles = new Map<string, string>();
  const dbIds = [...databaseIds].slice(0, 100);
  if (dbIds.length) {
    const snaps = await ctx.db.getAll(...dbIds.map((id) => ctx.db.collection(COLLECTIONS.databases).doc(id)));
    for (const s of snaps) {
      const d = s.data() as Database | undefined;
      if (d && d.workspaceId === ctx.workspaceId && d.containerPageId === page.id) dbTitles.set(s.id, d.title || 'Untitled database');
    }
  }
  const base = appBaseUrl();
  const body = blocksToMarkdown(blocks, {
    pageHref: (id) => rowUrl(base, ctx.workspaceId, id),
    pageTitle: (id) => titles.get(id) || 'Linked page',
    database: (id) => `[${escapeText(`Database: ${dbTitles.get(id) || 'Untitled database'}`)}](${rowUrl(base, ctx.workspaceId, page.id)})`,
  });
  const props = await propertyLines(ctx.db, page, ctx.principals);
  const parts = [`# ${escapeText(page.title || 'Untitled')}`];
  if (props.length) parts.push(props.map((p) => `${p.name}: ${p.value}`.replace(/\n/g, ' ')).join('\n'));
  if (body) parts.push(body);
  return `${parts.join('\n\n')}\n`;
}

const PRINT_CSS = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #fff; color: #1c1d21; font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 32px 64px; }
  h1 { font-size: 2.1em; line-height: 1.2; margin: 0 0 .6em; }
  h2 { font-size: 1.5em; margin: 1.6em 0 .5em; } h3 { font-size: 1.25em; margin: 1.4em 0 .4em; } h4 { margin: 1.2em 0 .3em; }
  p { margin: .4em 0; } ul, ol { padding-left: 1.5em; margin: .4em 0; } li { margin: .15em 0; }
  a { color: #8a5a00; } blockquote { margin: .8em 0; padding: .2em 1em; border-left: 3px solid #d4a017; color: #44464f; }
  code { font: .9em/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: #f3f3f5; padding: .1em .3em; border-radius: 4px; }
  pre { background: #f6f6f8; padding: 12px 14px; border-radius: 6px; overflow-x: auto; } pre code { background: none; padding: 0; }
  table { border-collapse: collapse; margin: .8em 0; width: auto; max-width: 100%; } th { background: #f6f6f8; text-align: left; }
  img { max-width: 100%; height: auto; } figure { margin: 1em 0; } figcaption { color: #6b7283; font-size: .9em; }
  hr { border: 0; border-top: 1px solid #e3e3e8; margin: 1.6em 0; }
  footer { margin-top: 48px; padding-top: 12px; border-top: 1px solid #e3e3e8; color: #8b8f9c; font-size: 12px; }
  @page { margin: 16mm 14mm; }
  @media print {
    main { max-width: none; padding: 0; }
    a { color: inherit; text-decoration: underline; }
    h1, h2, h3, h4 { break-after: avoid; page-break-after: avoid; }
    pre, table, figure, blockquote, img { break-inside: avoid; page-break-inside: avoid; }
  }
`;

/** Page → standalone HTML document with print styles (also the "Save as PDF" source). */
export async function pageToHtmlDocument(ctx: WsContext, page: Page): Promise<string> {
  const rendered = await renderPage(ctx.db, wsBucket(ctx), page, appBaseUrl(), ctx.principals);
  const date = new Date().toISOString().slice(0, 10);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(rendered.title)}</title><style>${PRINT_CSS}</style></head><body><main>${rendered.bodyHtml}<footer>Exported from ${escapeHtml(APP_NAME)} on ${date} · <a href="${escapeHtml(rendered.url)}">${escapeHtml(rendered.url)}</a></footer></main></body></html>`;
}

export async function exportPage(ctx: WsContext, pageId: string, format: 'md' | 'html' | 'pdf'): Promise<{ filename: string; contentType: string; body: string }> {
  const page = await loadPage(ctx, pageId);
  assertCanView(ctx, page);
  if (page.isDatabaseContainer) throw new HttpError(400, 'Export databases as CSV from the database’s menu.', 'bad_request');
  const body = format === 'md' ? await pageToMarkdown(ctx, page) : await pageToHtmlDocument(ctx, page);
  await recordAudit(ctx.db, {
    workspaceId: ctx.workspaceId,
    actorId: ctx.uid,
    action: 'page.exported',
    targetId: page.id,
    targetTitle: page.title,
    details: { format: format === 'md' ? 'markdown' : format },
  }).catch(() => undefined);
  return format === 'md'
    ? { filename: safeFileName(page.title, 'md'), contentType: 'text/markdown; charset=utf-8', body }
    : { filename: safeFileName(page.title, 'html'), contentType: 'text/html; charset=utf-8', body };
}
