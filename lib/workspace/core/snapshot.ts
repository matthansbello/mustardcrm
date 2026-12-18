/**
 * Yjs snapshot storage (ADR-005): the latest merged state of a page lives in Cloud Storage
 * at ydocs/{pageId}/snapshot.bin. Every writer — the Next.js content route, the Hocuspocus
 * collab server and server-side restores — merges into it under an `ifGenerationMatch`
 * precondition, so concurrent writers never lose each other's edits (Yjs merges are
 * commutative and idempotent).
 *
 * Framework-free: takes a Storage bucket, imports only `yjs` and shared config.
 */
import * as Y from 'yjs';
import type { Storage } from 'firebase-admin/storage';
import { ydocSnapshotPath } from '../shared/config';

export type WsBucket = ReturnType<Storage['bucket']>;

/** Error with an HTTP-ish status, mapped to HttpError by the Next.js layer. */
export class ContentError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string
  ) {
    super(message);
  }
}

const MAX_RETRIES = 6;
export const MAX_UPDATE_BYTES = 8 * 1024 * 1024;

export function isNotFound(err: unknown) {
  const code = (err as { code?: unknown })?.code;
  return code === 404 || code === '404' || /No such object|Not Found/i.test(String((err as Error)?.message));
}

function isPreconditionFailed(err: unknown) {
  const code = (err as { code?: unknown })?.code;
  return code === 412 || code === '412' || /precondition/i.test(String((err as Error)?.message));
}

/** Latest merged state + its Storage generation ('0' when the page has no content yet). */
export async function readSnapshot(bucket: WsBucket, pageId: string): Promise<{ state: Uint8Array; generation: string }> {
  const file = bucket.file(ydocSnapshotPath(pageId));
  try {
    const [meta] = await file.getMetadata();
    const generation = String(meta.generation ?? '0');
    const [buf] = await bucket.file(ydocSnapshotPath(pageId), { generation }).download();
    return { state: new Uint8Array(buf), generation };
  } catch (err) {
    if (isNotFound(err)) return { state: new Uint8Array(), generation: '0' };
    throw err;
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Merge `update` (a Yjs update or full state) into the stored snapshot. Returns the merged
 * document and state; `changed` is false when the update added nothing.
 */
export async function mergeIntoSnapshot(
  bucket: WsBucket,
  pageId: string,
  update: Uint8Array
): Promise<{ doc: Y.Doc; state: Uint8Array; changed: boolean }> {
  if (update.byteLength > MAX_UPDATE_BYTES) throw new ContentError(413, 'This change is too large to save.', 'too_large');

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const { state, generation } = await readSnapshot(bucket, pageId);
    const doc = new Y.Doc({ gc: true });
    try {
      if (state.byteLength) Y.applyUpdate(doc, state);
      if (update.byteLength) Y.applyUpdate(doc, update);
    } catch {
      throw new ContentError(400, 'The content update could not be read.', 'bad_update');
    }
    const merged = Y.encodeStateAsUpdate(doc);
    if (state.byteLength && equalBytes(merged, state)) return { doc, state: merged, changed: false };
    if (!state.byteLength && !update.byteLength) return { doc, state: merged, changed: false };

    try {
      await bucket.file(ydocSnapshotPath(pageId)).save(Buffer.from(merged), {
        resumable: false,
        contentType: 'application/octet-stream',
        // 0 = "only if the object doesn't exist yet".
        preconditionOpts: { ifGenerationMatch: generation },
        metadata: { cacheControl: 'private, max-age=0, no-store' },
      });
      return { doc, state: merged, changed: true };
    } catch (err) {
      if (isPreconditionFailed(err)) {
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1) + Math.random() * 60));
        continue;
      }
      throw err;
    }
  }
  throw new ContentError(409, 'The page is being saved by others right now. Retrying…', 'conflict');
}
