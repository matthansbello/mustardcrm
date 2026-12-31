import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/workspace/server/templates', () => ({ installTemplateDefinition: vi.fn(async () => ({ rootPageId: 'root', page: { id: 'root' } })) }));

import { createAiAccessChecker, fakeProvider, setFakeAiHandler, type AiProvider, type AiRequest } from '@/lib/workspace/core/ai';
import { createGeneratedDatabase, proposeRows, searchableDatabases, smartSearch, writeFormula } from '@/lib/workspace/server/ai/generate';
import { requireAi, type AiGuard } from '@/lib/workspace/server/ai/guard';
import type { WsContext } from '@/lib/workspace/server/context';
import { installTemplateDefinition } from '@/lib/workspace/server/templates';
import { principalsFor } from '@/lib/workspace/shared/permissions';

// --- A small in-memory Firestore: doc get/set/update, where(==)…get, getAll, transactions ----------
type Doc = Record<string, unknown>;
const docs = new Map<string, Doc>();
const field = (d: Doc | undefined, path: string) => path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Doc)[k] : undefined), d);
const snap = (path: string) => {
  const d = docs.get(path);
  return { id: path.split('/')[1], exists: !!d, data: () => d, get: (f: string) => field(d, f) };
};
const docRef = (name: string, id: string) => ({
  path: `${name}/${id}`,
  get: async () => snap(`${name}/${id}`),
  set: async (v: Doc) => void docs.set(`${name}/${id}`, v),
  update: async (v: Doc) => void docs.set(`${name}/${id}`, { ...docs.get(`${name}/${id}`), ...v }),
});
function query(name: string, filters: [string, unknown][] = []) {
  return {
    where: (f: string, _op: string, v: unknown) => query(name, [...filters, [f, v]]),
    limit: () => query(name, filters),
    get: async () => ({
      docs: [...docs.keys()]
        .filter((k) => k.startsWith(`${name}/`) && filters.every(([f, v]) => field(docs.get(k), f) === v))
        .map((k) => ({ ...snap(k), data: () => docs.get(k)! })),
    }),
  };
}
const fakeDb = {
  collection: (name: string) => ({ doc: (id: string) => docRef(name, id), ...query(name) }),
  getAll: async (...refs: { path: string }[]) => refs.map((r) => snap(r.path)),
  runTransaction: async <T,>(fn: (tx: unknown) => Promise<T>) =>
    fn({ get: (r: { get: () => unknown }) => r.get(), set: (r: { path: string }, v: Doc) => docs.set(r.path, v), update: (r: { path: string }, v: Doc) => docs.set(r.path, { ...docs.get(r.path), ...v }) }),
  batch: () => ({ set: () => undefined, commit: async () => undefined }),
};

const MEMBER_ACL = { owners: ['owner'], editors: ['ws:ws1:member'], commenters: [], viewers: [] };
const page = (id: string, extra: Doc = {}) => ({ id, workspaceId: 'ws1', title: id, ancestorIds: [], teamspaceId: null, acl: MEMBER_ACL, deletedAt: null, archivedAt: null, ...extra });
const PROPS = {
  title: { id: 'title', name: 'Task', type: 'title' },
  pri: { id: 'pri', name: 'Priority', type: 'select', options: [{ id: 'hi', name: 'High', color: 'red' }] },
  pts: { id: 'pts', name: 'Points', type: 'number' },
};
const database = (id: string, containerPageId: string, title = id) => ({ id, workspaceId: 'ws1', containerPageId, title, properties: PROPS, propertyOrder: Object.keys(PROPS) });

let calls: AiRequest[] = [];
function setup(role: 'member' | 'guest' = 'member') {
  const principals = principalsFor('u1', 'ws1', role, []);
  const ctx = { db: fakeDb, uid: 'u1', workspaceId: 'ws1', principals, member: { role }, requestId: 't' } as unknown as WsContext;
  const generateObject = vi.fn(fakeProvider.generateObject) as AiProvider['generateObject'];
  const provider: AiProvider = { ...fakeProvider, generateObject };
  const record = vi.fn(async () => undefined);
  const guard = { provider, workspace: {}, timeZone: 'Africa/Lagos', access: createAiAccessChecker(fakeDb as never, principals), record } as unknown as AiGuard;
  return { ctx, guard, generateObject, record };
}

beforeEach(() => {
  docs.clear();
  calls = [];
  docs.set('ws_members/ws1_u1', { uid: 'u1', workspaceId: 'ws1', displayName: 'Me', email: 'me@x.io', status: 'active', role: 'member' });
  // Visible, excluded (via a parent), teamspace off, no access, trashed.
  docs.set('ws_pages/c-ok', page('c-ok', { lastEditedAt: '2026-12-01' }));
  docs.set('ws_pages/secret-parent', page('secret-parent', { aiExcluded: true }));
  docs.set('ws_pages/c-excluded', page('c-excluded', { ancestorIds: ['secret-parent'] }));
  docs.set('ws_teamspaces/t-off', { id: 't-off', aiEnabled: false });
  docs.set('ws_pages/c-ts', page('c-ts', { teamspaceId: 't-off' }));
  docs.set('ws_pages/c-private', page('c-private', { acl: { owners: ['someone'], editors: [], commenters: [], viewers: [] } }));
  docs.set('ws_pages/c-trash', page('c-trash', { deletedAt: '2026-12-01' }));
  for (const [id, c] of [['ok', 'c-ok'], ['excluded', 'c-excluded'], ['ts', 'c-ts'], ['private', 'c-private'], ['trash', 'c-trash']]) {
    docs.set(`ws_databases/${id}`, database(id, c, `DB ${id}`));
  }
  setFakeAiHandler((req) => {
    calls.push(req);
    return {};
  });
});
afterEach(() => setFakeAiHandler(null));

describe('AI generation respects access before the model', () => {
  for (const id of ['excluded', 'ts', 'private', 'trash']) {
    it(`rows: refuses database "${id}" without calling the model`, async () => {
      const { ctx, guard, generateObject } = setup();
      await expect(proposeRows(ctx, guard, id, '- one\n- two')).rejects.toMatchObject({ code: expect.stringMatching(/^ai_/) });
      await expect(writeFormula(ctx, guard, { databaseId: id, request: 'double points' })).rejects.toMatchObject({ code: expect.stringMatching(/^ai_/) });
      expect(generateObject).not.toHaveBeenCalled();
    });
  }

  it('rows: needs edit access', async () => {
    docs.set('ws_pages/c-ok', page('c-ok', { acl: { owners: ['x'], editors: [], commenters: [], viewers: ['ws:ws1:member'] } }));
    const { ctx, guard, generateObject } = setup();
    await expect(proposeRows(ctx, guard, 'ok', 'x')).rejects.toMatchObject({ status: 403 });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it('rows: converts the answer and records usage', async () => {
    setFakeAiHandler(() => ({ object: { rows: [{ title: 'Ship it', values: { Priority: 'high', Points: 3 } }] } }));
    const { ctx, guard, record } = setup();
    const res = await proposeRows(ctx, guard, 'ok', '- ship it, high, 3 points');
    expect(res.rows).toEqual([{ title: 'Ship it', properties: { pri: 'hi', pts: 3 } }]);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('formula: only a checked expression comes back; both attempts are counted', async () => {
    let n = 0;
    setFakeAiHandler(() => ({ object: { expression: n++ === 0 ? 'prop("Cost") * 2' : 'prop("Points") * 2' } }));
    const { ctx, guard, record } = setup();
    const res = await writeFormula(ctx, guard, { databaseId: 'ok', propertyId: null, request: 'double the points' });
    expect(res.expression).toBe('prop("Points") * 2');
    expect(record).toHaveBeenCalledTimes(2);
  });
});

describe('smart search', () => {
  it('only offers schemas of databases the caller may view and AI may read', async () => {
    const { ctx, guard } = setup();
    const dbs = await searchableDatabases(ctx, guard);
    expect(dbs.map((d) => d.id)).toEqual(['ok']);
  });

  it('never puts other databases in the prompt and returns a validated filter', async () => {
    setFakeAiHandler((req) => {
      calls.push(req);
      return { object: { databaseId: 'ok', conditions: [{ property: 'Priority', operator: 'is', value: 'High' }], summary: 'High priority' } };
    });
    const { ctx, guard } = setup();
    const res = await smartSearch(ctx, guard, 'high priority tasks');
    expect(calls).toHaveLength(1);
    const text = calls[0].messages.map((m) => m.text).join('\n');
    expect(text).toContain('DB ok');
    for (const hidden of ['DB excluded', 'DB ts', 'DB private', 'DB trash']) expect(text).not.toContain(hidden);
    expect(res.result).toMatchObject({ databaseId: 'ok', containerPageId: 'c-ok', filter: { children: [{ propertyId: 'pri', operator: 'is', value: 'hi' }] } });
  });

  it('retries once with the validation errors, then gives up politely', async () => {
    setFakeAiHandler((req) => {
      calls.push(req);
      return { object: { databaseId: 'ok', conditions: [{ property: 'Budget', operator: 'gt', value: 5 }] } };
    });
    const { ctx, guard, record } = setup();
    const res = await smartSearch(ctx, guard, 'big budget');
    expect(calls).toHaveLength(2);
    expect(calls[1].messages.at(-1)?.text).toContain('Budget');
    expect(res.result).toBeNull();
    expect(res.message).toMatch(/rephras/);
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('refuses to answer with a database it was not shown', async () => {
    setFakeAiHandler(() => ({ object: { databaseId: 'private', conditions: [] } }));
    const { ctx, guard } = setup();
    const res = await smartSearch(ctx, guard, 'secret stuff');
    expect(res.result).toBeNull();
  });
});

describe('creating a generated database', () => {
  it('re-validates the proposal and installs it as a template', async () => {
    const { ctx } = setup();
    await createGeneratedDatabase(ctx, { title: 'Books', properties: [{ name: 'Author', type: 'text' }, { name: 'Bad', type: 'rollup' }], views: [], rows: [] }, { type: 'private' });
    const def = vi.mocked(installTemplateDefinition).mock.calls[0][1];
    const db = def.root.children![0];
    expect(db.kind === 'database' && db.properties.map((p) => p.type)).toEqual(['text']);
  });

  it('is refused for guests', async () => {
    const { ctx } = setup('guest');
    await expect(createGeneratedDatabase(ctx, { title: 'X', properties: [{ name: 'A', type: 'text' }], views: [], rows: [] }, { type: 'private' })).rejects.toMatchObject({ status: 403 });
  });
});

describe('guard limits', () => {
  const ws = (settings: Doc) => docs.set('ws_workspaces/ws1', { id: 'ws1', settings: { aiEnabled: true, timezone: 'Africa/Lagos', ...settings } });
  const ctxFor = (role: 'member' | 'guest' = 'member') => ({ db: fakeDb, uid: 'u1', workspaceId: 'ws1', principals: [], member: { role }, requestId: 't' }) as unknown as WsContext;

  it('blocks guests, a disabled workspace, a used-up monthly limit and the per-minute limit', async () => {
    ws({});
    await expect(requireAi(ctxFor('guest'), 'editor')).rejects.toMatchObject({ code: 'ai_forbidden' });
    ws({ aiEnabled: false });
    await expect(requireAi(ctxFor(), 'editor')).rejects.toMatchObject({ code: 'ai_disabled' });

    ws({ aiLimits: { userMonthlyTokens: 100, workspaceMonthlyTokens: 10_000, perMinute: 2 } });
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
    docs.set(`ws_ai_usage/ws1_u1_${month}`, { inputTokens: 80, outputTokens: 20 });
    await expect(requireAi(ctxFor(), 'editor')).rejects.toMatchObject({ status: 429, code: 'ai_limit' });

    docs.delete(`ws_ai_usage/ws1_u1_${month}`);
    await expect(requireAi(ctxFor(), 'editor')).resolves.toBeTruthy();
    await expect(requireAi(ctxFor(), 'editor')).resolves.toBeTruthy();
    await expect(requireAi(ctxFor(), 'editor')).rejects.toMatchObject({ status: 429, code: 'ai_rate_limited' });
  });
});
