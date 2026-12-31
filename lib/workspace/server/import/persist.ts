import 'server-only';
import { afterContentSaved } from '@/lib/workspace/core/afterSave';
import { purgePageTree } from '@/lib/workspace/core/purge';
import { coreEnvFromProcess, recordAudit } from '@/lib/workspace/core/records';
import { COLLECTIONS, uploadFolder } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import { mdBlocksToYUpdate } from '@/lib/workspace/shared/markdown';
import type { ImportProgress, ImportSummary } from '@/lib/workspace/shared/importExport';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import { keysAfter } from '@/lib/workspace/shared/sortKey';
import type { Page } from '@/lib/workspace/shared/types';
import { mergeUpdate, wsBucket } from '../content';
import { HttpError, nowIso, type WsContext } from '../context';
import { createPage, createRows, loadPage } from '../pages';
import { imageRefs, jobBlocks } from './convert';
import { contentJobs, IMPORT_LIMITS, type ImportPlan, type PlanNode } from './plan';

/**
 * Write an import plan (plan.ts) under `parent`:
 *  1. pages, databases (typed schema, rows) through createPage / createRows, so placement,
 *     permission checks and ACLs match pages created by hand;
 *  2. images referenced by the Markdown are copied to the page's Storage folder;
 *  3. content is converted with links resolved to the new ids and stored as Yjs snapshots,
 *     then derived data (preview, backlinks, search) is refreshed.
 * On failure everything created so far is purged (best effort), like template installs.
 */

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };

async function storeImage(ctx: WsContext, pageId: string, archivePath: string, bytes: Uint8Array): Promise<string> {
  const ext = (archivePath.split('.').pop() || 'png').toLowerCase();
  const safe = archivePath.split('/').pop()!.replace(/[^\w.\- ]+/g, '_').slice(-80) || `image.${ext}`;
  const path = `${uploadFolder(ctx.workspaceId, pageId)}/${newId(12)}-${safe}`;
  const downloadToken = crypto.randomUUID();
  const bucket = wsBucket(ctx);
  await bucket.file(path).save(Buffer.from(bytes), {
    resumable: false,
    contentType: MIME[ext] || 'application/octet-stream',
    metadata: { metadata: { firebaseStorageDownloadTokens: downloadToken }, cacheControl: 'private, max-age=3600' },
  });
  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${downloadToken}`;
}

export async function runImport(ctx: WsContext, plan: ImportPlan, parent: ParentRef, onProgress: (p: ImportProgress) => void = () => undefined): Promise<ImportSummary> {
  if (parent.type === 'database') throw new HttpError(400, 'Imports can’t go inside a database. Pick a page or a section.', 'bad_request');
  if (ctx.member?.role === 'guest') throw new HttpError(403, 'Guests can’t import pages.', 'forbidden');

  const jobs = contentJobs(plan);
  const total = plan.counts.pages + plan.counts.rows + jobs.length;
  let done = 0;
  const tick = (message: string, n = 1) => {
    done += n;
    onProgress({ done: Math.min(done, total), total, message });
  };

  const ids = new Map<string, string>();
  const warnings = [...plan.warnings];
  let root: Page | null = null;
  let images = 0;

  const createNode = async (node: PlanNode, at: ParentRef, sortKey?: string): Promise<Page> => {
    if (node.kind === 'page') {
      const { page } = await createPage(ctx, { parent: at, kind: 'page', title: node.title, sortKey });
      if (!page) throw new HttpError(500, 'Could not create a page.', 'internal');
      ids.set(node.key, page.id);
      root ??= page;
      tick(`Created “${node.title || 'Untitled'}”`);
      const keys = keysAfter(null, node.children.length);
      for (let i = 0; i < node.children.length; i++) await createNode(node.children[i], { type: 'page', id: page.id }, keys[i]);
      return page;
    }

    const created = await createPage(ctx, { parent: at, kind: 'database', title: node.title, sortKey, icon: null });
    if (!created.page || !created.database || !created.view) throw new HttpError(500, 'Could not create a database.', 'internal');
    ids.set(node.key, created.page.id);
    root ??= created.page;
    const { schema } = node.csv;
    const now = nowIso();
    await ctx.db.collection(COLLECTIONS.databases).doc(created.database.id).update({
      properties: schema.properties,
      propertyOrder: schema.propertyOrder,
      titlePropertyId: schema.titlePropertyId,
      updatedAt: now,
      updatedBy: ctx.uid,
    });
    await ctx.db.collection(COLLECTIONS.views).doc(created.view.id).update({ visibleProperties: schema.propertyOrder, updatedAt: now, updatedBy: ctx.uid });
    tick(`Created database “${node.title}”`);

    // createRows writes rows + the database counter in one transaction (≤ 500 writes).
    for (let i = 0; i < node.rows.length; i += 400) {
      const chunk = node.rows.slice(i, i + 400);
      const res = await createRows(
        ctx,
        created.database.id,
        chunk.map((r) => ({ title: r.title, properties: r.properties }))
      );
      res.ids.forEach((id, k) => ids.set(chunk[k].key, id));
      tick(`Added ${Math.min(i + 400, node.rows.length)} of ${node.rows.length} rows to “${node.title}”`, chunk.length);
    }
    for (const row of node.rows) {
      const rowId = ids.get(row.key);
      if (!rowId || !row.children.length) continue;
      const keys = keysAfter(null, row.children.length);
      for (let i = 0; i < row.children.length; i++) await createNode(row.children[i], { type: 'page', id: rowId }, keys[i]);
    }
    return created.page;
  };

  try {
    await createNode(plan.root, parent);

    const env = coreEnvFromProcess(ctx.db);
    const bucket = wsBucket(ctx);
    for (const job of jobs) {
      const pageId = ids.get(job.key);
      if (!pageId) continue;
      const urls = new Map<string, string>();
      for (const ref of imageRefs(job.markdown, job.path)) {
        const bytes = plan.assets.get(ref);
        if (!bytes) continue;
        if (images >= IMPORT_LIMITS.maxImages) {
          warnings.push(`Only the first ${IMPORT_LIMITS.maxImages} images were imported.`);
          break;
        }
        try {
          urls.set(ref, await storeImage(ctx, pageId, ref, bytes));
          images++;
        } catch (err) {
          warnings.push(`Image ${ref} could not be uploaded.`);
          console.error(JSON.stringify({ severity: 'WARNING', scope: 'ws', label: 'import.image', ref, message: String(err) }));
        }
      }
      const blocks = jobBlocks(plan, job, ids, (p) => urls.get(p) ?? null);
      const page = await loadPage(ctx, pageId);
      const { doc, state, changed } = await mergeUpdate(ctx, pageId, mdBlocksToYUpdate(blocks));
      if (changed) await afterContentSaved(env, bucket, { page, uid: ctx.uid, doc, state });
      tick(`Wrote “${page.title || 'Untitled'}”`);
    }
  } catch (err) {
    const created = root as Page | null;
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'import.failed', rootPageId: created?.id ?? null, message: err instanceof Error ? err.message : String(err) }));
    if (created) {
      await purgePageTree(ctx.db, wsBucket(ctx), created).catch((cleanupErr) =>
        console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'import.cleanup', rootPageId: created.id, message: String(cleanupErr) }))
      );
    }
    if (err instanceof HttpError) throw err;
    throw new HttpError(500, 'The import failed and nothing was kept. Please try again.', 'import_failed');
  }

  const rootPage = root as Page | null;
  if (!rootPage) throw new HttpError(500, 'Nothing was imported.', 'internal');
  await recordAudit(ctx.db, {
    workspaceId: ctx.workspaceId,
    actorId: ctx.uid,
    action: 'page.imported',
    targetId: rootPage.id,
    targetTitle: rootPage.title,
    details: { notion: plan.notion, pages: plan.counts.pages, databases: plan.counts.databases, rows: plan.counts.rows, images },
  }).catch(() => undefined);

  return {
    rootPageId: rootPage.id,
    title: rootPage.title,
    pages: plan.counts.pages - plan.counts.databases,
    databases: plan.counts.databases,
    rows: plan.counts.rows,
    images,
    skipped: plan.skipped.slice(0, 50),
    warnings: [...new Set(warnings)].slice(0, 50),
  };
}
