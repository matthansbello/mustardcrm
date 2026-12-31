import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, YDOC_FRAGMENT, ydocSnapshotPath } from '../../../shared/config';
import type { WsBucket } from '../../snapshot';
import { fakeProvider } from '../fakeProvider';
import type { AiProvider } from '../provider';
import { deletePageChunks, enqueuePageIndex, indexPage, processIndexQueue } from '../indexer';
import { makePage, W } from './ragFakes';

// --- A tiny in-memory Firestore (just what the indexer uses) ----------------------------------

type Data = Record<string, unknown>;

function memoryDb() {
  const cols = new Map<string, Map<string, Data>>();
  const col = (name: string) => cols.get(name) ?? cols.set(name, new Map()).get(name)!;
  const snap = (name: string, id: string) => {
    const data = col(name).get(id);
    return { id, exists: !!data, data: () => data, get: (f: string) => data?.[f], ref: ref(name, id) };
  };
  function ref(name: string, id: string) {
    return {
      id,
      _col: name,
      get: async () => snap(name, id),
      set: async (d: Data, o?: { merge?: boolean }) => void col(name).set(id, o?.merge ? { ...(col(name).get(id) ?? {}), ...d } : { ...d }),
      update: async (d: Data) => void col(name).set(id, { ...(col(name).get(id) ?? {}), ...d }),
      delete: async () => void col(name).delete(id),
    };
  }
  type Filter = [string, string, unknown];
  function query(name: string, filters: Filter[] = [], max = Infinity) {
    const q = {
      where: (f: string, op: string, v: unknown) => query(name, [...filters, [f, op, v]], max),
      orderBy: () => q,
      select: () => q,
      limit: (n: number) => query(name, filters, n),
      get: async () => {
        const docs = [...col(name).keys()]
          .map((id) => snap(name, id))
          .filter((s) => filters.every(([f, op, v]) => (op === '==' ? s.get(f) === v : op === '<=' ? s.get(f) != null && String(s.get(f)) <= String(v) : true)))
          .slice(0, max);
        return { docs, size: docs.length, empty: !docs.length };
      },
    };
    return q;
  }
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ref(name, id), ...query(name) }),
    getAll: async (...refs: ReturnType<typeof ref>[]) => refs.map((r) => snap(r._col, r.id)),
    batch: () => {
      const ops: (() => Promise<void>)[] = [];
      return {
        set: (r: ReturnType<typeof ref>, d: Data, o?: { merge?: boolean }) => void ops.push(() => r.set(d, o)),
        update: (r: ReturnType<typeof ref>, d: Data) => void ops.push(() => r.update(d)),
        delete: (r: ReturnType<typeof ref>) => void ops.push(() => r.delete()),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };
  return { db: db as unknown as Firestore, col };
}

function bucketWith(files: Map<string, Uint8Array>): WsBucket {
  const file = (path: string, opts?: { generation?: string }) => ({
    getMetadata: async () => {
      if (!files.has(path)) throw Object.assign(new Error('No such object'), { code: 404 });
      return [{ generation: '1' }];
    },
    download: async () => {
      void opts;
      if (!files.has(path)) throw Object.assign(new Error('No such object'), { code: 404 });
      return [Buffer.from(files.get(path)!)];
    },
  });
  return { file } as unknown as WsBucket;
}

function docState(paragraphs: string[]): Uint8Array {
  const doc = new Y.Doc();
  const group = new Y.XmlElement('blockGroup');
  doc.getXmlFragment(YDOC_FRAGMENT).insert(0, [group]);
  for (const p of paragraphs) {
    const c = new Y.XmlElement('blockContainer');
    group.insert(group.length, [c]);
    const el = new Y.XmlElement('paragraph');
    c.insert(0, [el]);
    const t = new Y.XmlText();
    el.insert(0, [t]);
    t.insert(0, p);
  }
  return Y.encodeStateAsUpdate(doc);
}

function counting(): AiProvider & { embedCalls: number } {
  const p = { ...fakeProvider, embedCalls: 0 };
  p.embed = async (texts, kind) => {
    p.embedCalls++;
    return fakeProvider.embed(texts, kind);
  };
  return p;
}

function setup() {
  const { db, col } = memoryDb();
  const files = new Map<string, Uint8Array>();
  col(COLLECTIONS.workspaces).set(W, { id: W, settings: { aiEnabled: true, timezone: 'Africa/Lagos' } });
  const addPage = (id: string, over: Data = {}, body: string[] = []) => {
    col(COLLECTIONS.pages).set(id, { ...(makePage(id) as unknown as Data), ...over });
    if (body.length) files.set(ydocSnapshotPath(id), docState(body));
  };
  const provider = counting();
  return { db, col, files, addPage, provider, deps: { db, bucket: bucketWith(files), provider } };
}

describe('indexPage', () => {
  it('embeds chunks with the ACL copy, skips unchanged text, and refreshes metadata only on ACL change', async () => {
    const t = setup();
    t.addPage('p1', { title: 'Launch plan' }, ['The launch budget is 5 million naira.', 'Owner: Ada.']);
    expect(await indexPage(t.deps, 'p1')).toEqual({ status: 'indexed', chunks: 1 });
    const chunk = t.col(COLLECTIONS.embeddings).get('p1_0')!;
    expect(chunk).toMatchObject({ workspaceId: W, pageId: 'p1', chunkIndex: 0, title: 'Launch plan', aclReaders: ['u_owner', `ws:${W}:member`] });
    expect(String(chunk.text)).toContain('5 million naira');
    expect(t.provider.embedCalls).toBe(1);

    // Same text: no embedding call.
    expect(await indexPage(t.deps, 'p1')).toEqual({ status: 'unchanged', metadataUpdated: false });
    expect(t.provider.embedCalls).toBe(1);

    // ACL changed: chunk copy updated without re-embedding.
    t.col(COLLECTIONS.pages).set('p1', { ...t.col(COLLECTIONS.pages).get('p1')!, aclReaders: ['u_owner'] });
    expect(await indexPage(t.deps, 'p1')).toEqual({ status: 'unchanged', metadataUpdated: true });
    expect(t.col(COLLECTIONS.embeddings).get('p1_0')!.aclReaders).toEqual(['u_owner']);
    expect(t.provider.embedCalls).toBe(1);
  });

  it('deletes chunks of pages that become AI-excluded (directly or inherited), trashed or teamspace-off', async () => {
    const t = setup();
    t.addPage('parent', {}, ['parent text']);
    t.addPage('child', { ancestorIds: ['parent'] }, ['child secret text']);
    t.addPage('ts', { teamspaceId: 't1' }, ['teamspace text']);
    t.col(COLLECTIONS.teamspaces).set('t1', { id: 't1', workspaceId: W, aiEnabled: true });
    for (const id of ['parent', 'child', 'ts']) await indexPage(t.deps, id);
    expect(t.col(COLLECTIONS.embeddings).size).toBe(3);

    t.col(COLLECTIONS.pages).set('parent', { ...t.col(COLLECTIONS.pages).get('parent')!, aiExcluded: true });
    t.col(COLLECTIONS.teamspaces).set('t1', { id: 't1', workspaceId: W, aiEnabled: false });
    expect(await indexPage(t.deps, 'parent')).toEqual({ status: 'removed', reason: 'excluded' });
    expect(await indexPage(t.deps, 'child')).toEqual({ status: 'removed', reason: 'excluded' });
    expect(await indexPage(t.deps, 'ts')).toEqual({ status: 'removed', reason: 'teamspace_off' });
    expect(t.col(COLLECTIONS.embeddings).size).toBe(0);

    t.addPage('bin', { deletedAt: '2026-12-01T00:00:00.000Z' }, ['x']);
    expect(await indexPage(t.deps, 'bin')).toEqual({ status: 'removed', reason: 'deleted' });
  });

  it('respects the workspace AI switch and removes chunks of purged pages', async () => {
    const t = setup();
    t.addPage('p', {}, ['hello world']);
    await indexPage(t.deps, 'p');
    t.col(COLLECTIONS.workspaces).set(W, { id: W, settings: { aiEnabled: false } });
    t.col(COLLECTIONS.pages).set('p', { ...t.col(COLLECTIONS.pages).get('p')!, title: 'changed' });
    expect(await indexPage(t.deps, 'p')).toEqual({ status: 'skipped', reason: 'ai_off' });
    expect(t.provider.embedCalls).toBe(1);

    t.col(COLLECTIONS.pages).delete('p');
    expect(await indexPage(t.deps, 'p')).toEqual({ status: 'removed', reason: 'missing' });
    expect(t.col(COLLECTIONS.embeddings).size).toBe(0);
    expect(t.col(COLLECTIONS.aiIndex).has('p')).toBe(false);
  });

  it('drops stale chunks when a page shrinks', async () => {
    const t = setup();
    const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} ${'lorem ipsum dolor sit amet '.repeat(8)}`);
    t.addPage('p', {}, long);
    const first = await indexPage(t.deps, 'p');
    expect(first.status === 'indexed' && first.chunks).toBeGreaterThan(2);
    t.files.set(ydocSnapshotPath('p'), docState(['short now']));
    expect(await indexPage(t.deps, 'p')).toEqual({ status: 'indexed', chunks: 1 });
    expect([...t.col(COLLECTIONS.embeddings).keys()]).toEqual(['p_0']);
    expect(await deletePageChunks(t.db, 'p')).toBe(1);
  });

  it('queue: debounced enqueue, then the worker indexes due pages only', async () => {
    const t = setup();
    t.addPage('a', {}, ['alpha']);
    const now = new Date('2026-12-30T10:00:00.000Z');
    expect(await enqueuePageIndex(t.db, { id: 'a', workspaceId: W }, now)).toBe(true);
    // A second edit 5 s later lands within 30 s of the schedule: no extra write.
    expect(await enqueuePageIndex(t.db, { id: 'a', workspaceId: W }, new Date(now.getTime() + 5_000))).toBe(false);
    expect(await processIndexQueue({ ...t.deps, now: () => now })).toEqual({});
    const later = new Date(now.getTime() + 3 * 60_000);
    expect(await processIndexQueue({ ...t.deps, now: () => later })).toEqual({ indexed: 1 });
    expect(t.col(COLLECTIONS.aiIndex).get('a')).toMatchObject({ status: 'indexed', dueAt: null });
  });
});
