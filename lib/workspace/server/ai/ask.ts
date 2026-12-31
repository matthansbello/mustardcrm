import 'server-only';
/**
 * Ask the workspace (notionprd.md §9.2.2) for route handlers: Firestore implementations of the
 * retrieval ports (vector KNN over ws_embeddings + live page reads) and the streaming flow.
 * The permission post-filter itself lives in lib/workspace/core/ai/retrieval.ts.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { Page } from '@/lib/workspace/shared/types';
import { buildAskRequest, mapCitations, NOTHING_RELEVANT_TEXT, retrieve, type AskScope, type ChunkCandidate, type ChunkStore, type Citation, type LivePageSource } from '@/lib/workspace/core/ai/retrieval';
import { MAX_CHUNKS_PER_PAGE } from '@/lib/workspace/core/ai/chunk';
import type { AiStreamWriter } from './stream';
import type { AiGuard } from './guard';
import { HttpError, type WsContext } from '../context';
import { appendMessages, chatHistory, openChat } from './chats';

const pageUrl = (workspaceId: string) => (pageId: string) => `/w/${workspaceId}/p/${pageId}`;

function cosineDistance(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? 1 - dot / Math.sqrt(na * nb) : 1;
}

function toCandidate(id: string, data: Record<string, unknown>, distance: number): ChunkCandidate {
  return {
    id,
    pageId: String(data.pageId ?? ''),
    workspaceId: String(data.workspaceId ?? ''),
    chunkIndex: Number(data.chunkIndex) || 0,
    title: String(data.title ?? ''),
    heading: typeof data.heading === 'string' ? data.heading : null,
    text: String(data.text ?? ''),
    distance,
  };
}

/** Vector KNN (Firestore findNearest, COSINE), pre-filtered by workspace and teamspace scope. */
export function firestoreChunkStore(db: Firestore): ChunkStore {
  return {
    async nearest({ workspaceId, vector, limit, scope }) {
      const col = db.collection(COLLECTIONS.embeddings);
      if (scope.type === 'page') {
        // One page has few chunks: rank them in memory (no vector index needed).
        const snap = await col.where('workspaceId', '==', workspaceId).where('pageId', '==', scope.pageId).limit(MAX_CHUNKS_PER_PAGE).get();
        return snap.docs
          .map((d) => {
            const emb = d.get('embedding') as { toArray(): number[] } | undefined;
            return toCandidate(d.id, d.data(), emb ? cosineDistance(vector, emb.toArray()) : 1);
          })
          .sort((a, b) => a.distance - b.distance)
          .slice(0, limit);
      }
      let q = col.where('workspaceId', '==', workspaceId);
      if (scope.type === 'teamspace') q = q.where('teamspaceId', '==', scope.teamspaceId);
      const snap = await q.findNearest({ vectorField: 'embedding', queryVector: vector, limit, distanceMeasure: 'COSINE', distanceResultField: '_distance' }).get();
      return snap.docs.map((d) => toCandidate(d.id, d.data(), Number(d.get('_distance')) || 0));
    },
  };
}

export function firestorePageSource(db: Firestore): LivePageSource {
  return {
    async getPages(ids) {
      const out = new Map<string, Page>();
      const safe = ids.filter((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id));
      for (let i = 0; i < safe.length; i += 100) {
        const snaps = await db.getAll(...safe.slice(i, i + 100).map((id) => db.collection(COLLECTIONS.pages).doc(id)));
        snaps.forEach((s) => s.exists && out.set(s.id, { ...(s.data() as Page), id: s.id }));
      }
      return out;
    },
  };
}

export interface AskInput {
  question: string;
  chatId?: string | null;
  scope: AskScope;
}

/** Validate a scope against the caller's view of the page / teamspace (404 when not visible). */
async function checkScope(ctx: WsContext, guard: AiGuard, scope: AskScope): Promise<void> {
  if (scope.type === 'page') {
    const snap = await ctx.db.collection(COLLECTIONS.pages).doc(scope.pageId).get();
    const page = snap.exists ? ({ ...(snap.data() as Page), id: snap.id } as Page) : null;
    if (!page || page.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Page not found.', 'not_found');
    const blocked = await guard.access.check(page);
    if (blocked === 'no_access') throw new HttpError(404, 'Page not found.', 'not_found');
    if (blocked) throw new HttpError(403, blocked === 'excluded' ? 'This page is excluded from AI.' : blocked === 'teamspace_off' ? 'AI is turned off for this teamspace.' : 'This page is in the trash.', `ai_${blocked}`);
  }
  if (scope.type === 'teamspace') {
    const snap = await ctx.db.collection(COLLECTIONS.teamspaces).doc(scope.teamspaceId).get();
    if (!snap.exists || snap.get('workspaceId') !== ctx.workspaceId) throw new HttpError(404, 'Teamspace not found.', 'not_found');
    if (snap.get('aiEnabled') === false) throw new HttpError(403, 'AI is turned off for this teamspace.', 'ai_teamspace_off');
  }
}

export async function runAsk(ctx: WsContext, guard: AiGuard, input: AskInput, out: AiStreamWriter, signal: AbortSignal): Promise<{ chatId: string; citations: Citation[]; found: boolean }> {
  await checkScope(ctx, guard, input.scope);
  const chat = await openChat(ctx, input.chatId, 'ask', input.question);
  const { sources, usage, dropped } = await retrieve({
    question: input.question,
    workspaceId: ctx.workspaceId,
    scope: input.scope,
    provider: guard.provider,
    store: firestoreChunkStore(ctx.db),
    pages: firestorePageSource(ctx.db),
    access: guard.access,
  });
  await guard.record(usage, 'embed');
  if (Object.keys(dropped).length) console.info(JSON.stringify({ severity: 'INFO', scope: 'ws-ai', label: 'ask.postfilter', requestId: ctx.requestId, dropped }));

  let text: string;
  let citations: Citation[] = [];
  if (!sources.length) {
    // Nothing relevant the user may see: say so, without calling the model (no guessing).
    text = NOTHING_RELEVANT_TEXT;
    out.chunk(text);
  } else {
    const res = await guard.provider.stream({ ...buildAskRequest(input.question, sources, chatHistory(chat)), signal }, (t) => out.chunk(t));
    await guard.record(res.usage);
    text = res.finishReason === 'blocked' ? 'The AI declined to answer this question.' : res.text;
    citations = mapCitations(text, sources, pageUrl(ctx.workspaceId));
  }
  await appendMessages(ctx, chat, [
    { role: 'user', text: input.question },
    { role: 'model', text, citations },
  ], { scope: input.scope });
  return { chatId: chat.id, citations, found: sources.length > 0 };
}
