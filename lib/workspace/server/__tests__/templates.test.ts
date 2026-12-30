import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { YDOC_FRAGMENT } from '@/lib/workspace/shared/config';
import type { Database, DatabaseView, Page } from '@/lib/workspace/shared/types';

// --- Fakes for the Admin SDK boundary --------------------------------------------------------

vi.mock('server-only', () => ({}));

const snapshots = new Map<string, Uint8Array>();
vi.mock('@/lib/workspace/core/snapshot', () => ({
  mergeIntoSnapshot: vi.fn(async (_bucket: unknown, pageId: string, update: Uint8Array) => {
    snapshots.set(pageId, update);
    return { doc: new Y.Doc(), state: update, changed: true };
  }),
}));
const purged: string[] = [];
vi.mock('@/lib/workspace/core/purge', () => ({
  purgePageTree: vi.fn(async (_db: unknown, _bucket: unknown, page: { id: string }) => {
    purged.push(page.id);
    return 1;
  }),
}));
vi.mock('@/lib/workspace/server/content', () => ({ wsBucket: () => ({}) }));

let seq = 0;
const createCalls: { parent: { type: string; id?: string }; kind: string; inline?: boolean; title?: string }[] = [];
let failCreateAfter = Infinity;
const ACL = { owners: ['user1'], editors: ['ts:team'], commenters: [], viewers: [] };
const fakePage = (id: string, title: string, ancestorIds: string[]): Page =>
  ({ id, title, ancestorIds, acl: ACL, teamspaceId: 'team', workspaceId: 'ws', plainTextPreview: '' }) as unknown as Page;

vi.mock('@/lib/workspace/server/pages', () => ({
  createPage: vi.fn(async (_ctx: unknown, input: { parent: { type: string; id?: string }; kind: string; inline?: boolean; title?: string }) => {
    createCalls.push(input);
    if (createCalls.length > failCreateAfter) throw new Error('boom');
    const hostAncestors = input.parent.type === 'page' ? [...(pageAncestors.get(input.parent.id!) ?? []), input.parent.id!] : [];
    const dbFor = (containerPageId: string): { database: Database; view: DatabaseView } => {
      const dbId = `db${++seq}`;
      return {
        database: { id: dbId, containerPageId } as Database,
        view: { id: `view${++seq}` } as DatabaseView,
      };
    };
    if (input.kind === 'database' && input.inline) return { page: null, ...dbFor(input.parent.id!) };
    const id = `page${++seq}`;
    pageAncestors.set(id, hostAncestors);
    const page = fakePage(id, input.title ?? '', hostAncestors);
    if (input.kind === 'database') return { page, ...dbFor(id) };
    return { page, database: null, view: null };
  }),
}));
const pageAncestors = new Map<string, string[]>();

type Op = { op: 'set' | 'update' | 'delete'; path: string; data?: Record<string, unknown> };
const commits: Op[][] = [];

function hasUndefined(v: unknown): boolean {
  if (v === undefined) return true;
  if (Array.isArray(v)) return v.some(hasUndefined);
  if (v && typeof v === 'object') return Object.values(v).some(hasUndefined);
  return false;
}

function fakeDb() {
  const ref = (col: string, id: string) => ({
    path: `${col}/${id}`,
    get: async () => ({ data: () => (col === 'ws_workspaces' ? { settings: { timezone: 'Africa/Lagos' } } : undefined) }),
  });
  return {
    collection: (col: string) => ({ doc: (id: string) => ref(col, id) }),
    batch: () => {
      const ops: Op[] = [];
      return {
        set: (r: { path: string }, data: Record<string, unknown>) => ops.push({ op: 'set', path: r.path, data }),
        update: (r: { path: string }, data: Record<string, unknown>) => ops.push({ op: 'update', path: r.path, data }),
        delete: (r: { path: string }) => ops.push({ op: 'delete', path: r.path }),
        commit: async () => {
          for (const o of ops) if (o.op !== 'delete' && hasUndefined(o.data)) throw new Error(`undefined value in ${o.path}`);
          commits.push(ops);
        },
      };
    },
  };
}

const { installTemplate } = await import('../templates');
const { TEMPLATES } = await import('@/lib/workspace/shared/templates');

// Cast: the installer only touches these fields of the context.
const ctx = () => ({ db: fakeDb(), uid: 'user1', workspaceId: 'ws', principals: [] }) as unknown as Parameters<typeof installTemplate>[0];

beforeEach(() => {
  seq = 0;
  createCalls.length = 0;
  commits.length = 0;
  snapshots.clear();
  purged.length = 0;
  failCreateAfter = Infinity;
  pageAncestors.clear();
});

describe('installTemplate', () => {
  it.each(TEMPLATES.map((t) => [t.id] as const))('installs %s with bounded batches and no undefined fields', async (id) => {
    const { rootPageId } = await installTemplate(ctx(), id, { type: 'teamspace', id: 'team' });
    expect(rootPageId).toBe('page1');
    expect(createCalls[0]).toMatchObject({ parent: { type: 'teamspace', id: 'team' }, kind: 'page' });
    for (const c of createCalls.slice(1)) expect(c.parent.type).toBe('page');
    expect(commits.length).toBeGreaterThan(0);
    for (const batch of commits) expect(batch.length).toBeLessThanOrEqual(450);
    expect(snapshots.has(rootPageId)).toBe(true);
    expect(purged).toEqual([]);
  });

  it('writes rows that inherit the container ACL, relations on both sides and the database schema', async () => {
    await installTemplate(ctx(), 'projects-tasks', { type: 'private' });
    const ops = commits.flat();
    const rows = ops.filter((o) => o.op === 'set' && o.path.startsWith('ws_pages/')).map((o) => o.data as unknown as Page);
    const real = rows.filter((r) => !r.isTemplate);
    const templates = rows.filter((r) => r.isTemplate);
    expect(real).toHaveLength(14);
    expect(templates).toHaveLength(2);
    for (const r of rows) {
      expect(r.acl).toEqual(ACL);
      expect(r.inheritPermissions).toBe(true);
      expect(r.parentType).toBe('database');
      expect(r.ancestorIds.length).toBeGreaterThanOrEqual(2);
    }
    const dbUpdates = ops.filter((o) => o.op === 'update' && o.path.startsWith('ws_databases/'));
    expect(dbUpdates).toHaveLength(2);
    const tasksDb = dbUpdates.find((o) => (o.data!.subItems as unknown) !== null)!.data!;
    expect(tasksDb.rowCount).toBe(11);
    expect(tasksDb.dependencies).not.toBeNull();
    // Default views from createPage are replaced by the template's views.
    expect(ops.filter((o) => o.op === 'delete' && o.path.startsWith('ws_views/'))).toHaveLength(2);
    expect(ops.filter((o) => o.op === 'set' && o.path.startsWith('ws_views/'))).toHaveLength(9);
    // A row with content gets a snapshot that decodes to blocks.
    const website = real.find((r) => r.title === 'Website relaunch')!;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, snapshots.get(website.id)!);
    expect(doc.getXmlFragment(YDOC_FRAGMENT).toString()).toContain('Success looks like');
    expect(website.plainTextPreview).toContain('Goal');
  });

  it('cleans up the created tree when a later step fails', async () => {
    failCreateAfter = 2;
    await expect(installTemplate(ctx(), 'projects-tasks', { type: 'private' })).rejects.toMatchObject({ status: 500, code: 'install_failed' });
    expect(purged).toEqual(['page1']);
    expect(commits).toEqual([]);
  });

  it('rejects unknown templates and database parents', async () => {
    await expect(installTemplate(ctx(), 'nope', { type: 'private' })).rejects.toMatchObject({ status: 404 });
    await expect(installTemplate(ctx(), 'okrs', { type: 'database', id: 'x' })).rejects.toMatchObject({ status: 400 });
    expect(createCalls).toEqual([]);
  });
});
