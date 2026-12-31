/**
 * Test doubles for Ask-the-workspace tests: a minimal Firestore (doc get only, enough for
 * createAiAccessChecker) and an in-memory vector store that deliberately ignores every
 * filter, so the tests prove the post-filter alone keeps content safe.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS } from '../../../shared/config';
import type { Page, PageAcl } from '../../../shared/types';
import { fakeEmbedding } from '../fakeProvider';
import type { ChunkCandidate, ChunkStore, LivePageSource } from '../retrieval';

export const W = 'w1';
export const MEMBER = `ws:${W}:member`;

export function makePage(id: string, over: Partial<Page> & { acl?: PageAcl } = {}): Page {
  // Only the fields retrieval and the access checker read; the rest is irrelevant here.
  return {
    id,
    workspaceId: W,
    title: `Page ${id}`,
    ancestorIds: [],
    teamspaceId: null,
    aiExcluded: false,
    deletedAt: null,
    acl: { owners: ['u_owner'], editors: [MEMBER], commenters: [], viewers: [] },
    aclReaders: ['u_owner', MEMBER],
    ...over,
  } as unknown as Page;
}

export function fakeDb(pages: Map<string, Page>, teamspaces: Map<string, Record<string, unknown>> = new Map()): Firestore {
  const doc = (col: string, id: string) => ({
    async get() {
      const data = col === COLLECTIONS.pages ? pages.get(id) : col === COLLECTIONS.teamspaces ? teamspaces.get(id) : undefined;
      return { exists: !!data, id, data: () => data, get: (f: string) => (data as Record<string, unknown> | undefined)?.[f] };
    },
  });
  // Cast: only collection().doc().get() is used by createAiAccessChecker.
  return { collection: (col: string) => ({ doc: (id: string) => doc(col, id) }) } as unknown as Firestore;
}

export interface StoredChunk {
  id: string;
  pageId: string;
  workspaceId: string;
  chunkIndex: number;
  title: string;
  heading: string | null;
  text: string;
  /** Stale ACL copy (never trusted). */
  aclReaders: string[];
  vector: number[];
}

export function chunk(pageId: string, text: string, over: Partial<StoredChunk> = {}): StoredChunk {
  return { id: `${pageId}_0`, pageId, workspaceId: W, chunkIndex: 0, title: `Page ${pageId}`, heading: null, text, aclReaders: [MEMBER], vector: fakeEmbedding(text), ...over };
}

const cosineDistance = (a: number[], b: number[]) => {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return 1 - dot; // fake embeddings are unit vectors
};

/** Returns the nearest chunks of EVERY workspace and page, ignoring scope and ACL. */
export function leakyStore(chunks: StoredChunk[]): ChunkStore & { calls: number } {
  const store = {
    calls: 0,
    async nearest({ vector, limit }: { vector: number[]; limit: number }): Promise<ChunkCandidate[]> {
      store.calls++;
      return chunks
        .map((c) => ({ id: c.id, pageId: c.pageId, workspaceId: c.workspaceId, chunkIndex: c.chunkIndex, title: c.title, heading: c.heading, text: c.text, distance: cosineDistance(vector, c.vector) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, limit);
    },
  };
  return store;
}

export const pageSource = (pages: Map<string, Page>): LivePageSource => ({
  async getPages(ids) {
    return new Map(ids.filter((id) => pages.has(id)).map((id) => [id, pages.get(id)!] as const));
  },
});
