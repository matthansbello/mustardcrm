import 'server-only';
import type * as Y from 'yjs';
import { ContentError, mergeIntoSnapshot, readSnapshot } from '@/lib/workspace/core/snapshot';
import { HttpError, type WsContext } from './context';

/**
 * Page content persistence for Next.js route handlers (ADR-005). The storage logic lives in
 * lib/workspace/core so the collab server and Cloud Functions share it; this file only maps
 * its errors to HttpError.
 */
export { deriveContent, remapSnapshot, type DerivedContent } from '@/lib/workspace/core/derive';

export const wsBucket = (ctx: WsContext) => ctx.admin.adminStorage.bucket();

function mapError(err: unknown): never {
  if (err instanceof ContentError) throw new HttpError(err.status, err.message, err.code);
  throw err;
}

/** Latest merged state + its Storage generation ('0' when the page has no content yet). */
export async function loadSnapshot(ctx: WsContext, pageId: string): Promise<{ state: Uint8Array; generation: string }> {
  return readSnapshot(wsBucket(ctx), pageId).catch(mapError);
}

/** Merge `update` into the stored snapshot. Returns the merged state. */
export async function mergeUpdate(ctx: WsContext, pageId: string, update: Uint8Array): Promise<{ doc: Y.Doc; state: Uint8Array; changed: boolean }> {
  return mergeIntoSnapshot(wsBucket(ctx), pageId, update).catch(mapError);
}
