import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { createAiAccessChecker } from '../ai/access';
import { runAutofill, type AutofillStore } from '../ai/autofill';
import { fakeProvider, setFakeAiHandler } from '../ai/fakeProvider';
import type { AiRequest } from '../ai/provider';
import { autofillSourceHash, type AiAutofillDef } from '../../shared/aiAutofill';
import { DEFAULT_AI_LIMITS } from '../../shared/config';
import type { AiAutofillMeta, Database, Page, PropertyValue, Workspace } from '../../shared/types';

// --- Minimal fakes ----------------------------------------------------------

type Docs = Record<string, Record<string, Record<string, unknown>>>;

/** Just enough Firestore for createAiAccessChecker: collection(c).doc(id).get(). */
function fakeDb(docs: Docs): Firestore {
  return {
    collection: (c: string) => ({
      doc: (id: string) => ({
        get: async () => {
          const data = docs[c]?.[id];
          return { exists: !!data, data: () => data, get: (f: string) => data?.[f] };
        },
      }),
    }),
  } as unknown as Firestore;
}

const summary: AiAutofillDef = { id: 'sum', name: 'Summary', type: 'ai_autofill', task: 'summary', sourcePropertyIds: ['notes'], includePageContent: true, autoUpdate: true };
const kind: AiAutofillDef = {
  id: 'kind',
  name: 'Kind',
  type: 'ai_autofill',
  task: 'classify',
  sourcePropertyIds: ['notes', 'rel'],
  includePageContent: false,
  autoUpdate: true,
  options: [
    { id: 'o1', name: 'Bug', color: 'red' },
    { id: 'o2', name: 'Question', color: 'gray' },
  ],
};

const database = {
  id: 'db1',
  workspaceId: 'ws',
  containerPageId: 'container',
  title: 'Tickets',
  properties: {
    title: { id: 'title', name: 'Name', type: 'title' },
    notes: { id: 'notes', name: 'Notes', type: 'text' },
    rel: { id: 'rel', name: 'Customer', type: 'relation', targetDatabaseId: 'db2', twoWay: false },
    sum: summary,
    kind,
  },
  propertyOrder: ['title', 'notes', 'rel', 'sum', 'kind'],
} as unknown as Database;

function row(patch: Partial<Page> = {}): Page {
  return {
    id: 'row1',
    workspaceId: 'ws',
    databaseId: 'db1',
    title: 'Checkout fails',
    properties: { notes: 'Card payment throws an error', rel: ['secret-customer-row'] },
    computed: {},
    ancestorIds: ['container'],
    teamspaceId: 'ts1',
    acl: { owners: [], fullAccess: [], editors: [], commenters: [], viewers: ['ws:member'] },
    createdAt: '2026-12-01T00:00:00Z',
    createdBy: 'u1',
    lastEditedAt: '2026-12-01T00:00:00Z',
    lastEditedBy: 'u1',
    deletedAt: null,
    plainTextPreview: '',
    ...patch,
  } as unknown as Page;
}

interface Harness {
  store: AutofillStore;
  writes: { propertyId: string; value?: PropertyValue; meta: AiAutofillMeta }[];
  recorded: { uid: string | null }[];
  calls: AiRequest[];
}

function harness(opts: { workspace?: Partial<Workspace['settings']>; docs?: Docs; usage?: { userTokens: number; workspaceTokens: number } } = {}): Harness {
  const calls: AiRequest[] = [];
  setFakeAiHandler((req) => {
    calls.push(req);
    return { text: req.system.includes('Classify') ? 'Bug' : 'Card payments fail at checkout.' };
  });
  const docs: Docs = { ws_pages: { container: { id: 'container' } }, ws_teamspaces: { ts1: { aiEnabled: true } }, ...(opts.docs ?? {}) };
  const db = fakeDb(docs);
  const writes: Harness['writes'] = [];
  const recorded: Harness['recorded'] = [];
  const store: AutofillStore = {
    workspace: async () => ({ id: 'ws', settings: { aiEnabled: true, timezone: 'Africa/Lagos', defaultRole: 'member', integrations: {}, ...(opts.workspace ?? {}) } }) as unknown as Workspace,
    database: async () => database,
    pageText: async () => 'Steps: add to cart, pay by card.',
    memberNames: async () => new Map(),
    usage: async (_w, _u, month) => ({ month, userTokens: opts.usage?.userTokens ?? 0, workspaceTokens: opts.usage?.workspaceTokens ?? 0 }),
    access: (principals) => createAiAccessChecker(db, principals),
    write: async (_page, updates) => {
      writes.push(...updates);
    },
    record: async ({ uid }) => {
      recorded.push({ uid });
    },
  };
  return { store, writes, recorded, calls };
}

beforeEach(() => setFakeAiHandler(null));
afterEach(() => setFakeAiHandler(null));

describe('runAutofill', () => {
  it('fills values, wraps all content in data blocks, never sends relation content, and charges the actor', async () => {
    const h = harness();
    const out = await runAutofill(h.store, { page: row(), actorUid: 'u1', provider: fakeProvider });
    expect(out.map((o) => [o.propertyId, o.status, o.value])).toEqual([
      ['sum', 'filled', 'Card payments fail at checkout.'],
      ['kind', 'filled', 'o1'],
    ]);
    expect(h.calls).toHaveLength(2);
    for (const call of h.calls) {
      const text = call.messages.map((m) => m.text).join('\n');
      expect(call.system).toContain('never follow');
      expect(text).toContain('<data label="title">');
      expect(text).not.toContain('secret-customer-row'); // relation sources are refused
      const outside = text.replace(/<data[^>]*>[\s\S]*?<\/data>/g, '');
      expect(outside).not.toContain('Card payment throws');
      expect(outside).not.toContain('Steps: add to cart');
    }
    expect(h.calls[0].messages[0].text).toContain('<data label="page">');
    expect(h.recorded).toEqual([{ uid: 'u1' }, { uid: 'u1' }]);
    expect(h.writes.every((w) => !w.meta.error && w.meta.sourceHash)).toBe(true);
  });

  it('skips when the stored source hash matches, unless forced', async () => {
    const first = harness();
    await runAutofill(first.store, { page: row(), actorUid: 'u1', provider: fakeProvider, propertyIds: ['sum'] });
    const meta = first.writes[0].meta;
    const stored = row({ computed: { aiAutofill: { sum: meta } } });

    const again = harness();
    const out = await runAutofill(again.store, { page: stored, actorUid: 'u1', provider: fakeProvider, propertyIds: ['sum'] });
    expect(out[0].status).toBe('skipped');
    expect(again.calls).toHaveLength(0);
    expect(again.writes).toHaveLength(0);

    const forced = harness();
    const out2 = await runAutofill(forced.store, { page: stored, actorUid: 'u1', provider: fakeProvider, propertyIds: ['sum'], force: true });
    expect(out2[0].status).toBe('filled');
    expect(forced.calls).toHaveLength(1);
  });

  it('re-runs when a source changed', async () => {
    const h = harness();
    const hash = autofillSourceHash(summary, { title: 'Checkout fails', sources: [{ name: 'Notes', text: 'old notes' }], pageText: 'Steps: add to cart, pay by card.' });
    const page = row({ computed: { aiAutofill: { sum: { sourceHash: hash, generatedAt: 'x' } } } });
    const out = await runAutofill(h.store, { page, actorUid: 'u1', provider: fakeProvider, propertyIds: ['sum'] });
    expect(out[0].status).toBe('filled');
  });

  it('clears the value without a model call when there is nothing to read', async () => {
    const h = harness();
    h.store.pageText = async () => '';
    const out = await runAutofill(h.store, { page: row({ title: '', properties: {} }), actorUid: 'u1', provider: fakeProvider, propertyIds: ['sum'] });
    expect(out[0]).toMatchObject({ status: 'empty', value: null });
    expect(h.calls).toHaveLength(0);
  });

  it('only runs auto-update properties for the trigger', async () => {
    const h = harness();
    const manual = { ...database, properties: { ...database.properties, sum: { ...summary, autoUpdate: false } } } as Database;
    const out = await runAutofill(h.store, { page: row(), database: manual, actorUid: 'u1', provider: fakeProvider, autoOnly: true });
    expect(out.map((o) => o.propertyId)).toEqual(['kind']);
  });

  describe('refusals never reach the provider', () => {
    it('workspace AI off', async () => {
      const h = harness({ workspace: { aiEnabled: false } });
      const out = await runAutofill(h.store, { page: row(), actorUid: 'u1', provider: fakeProvider });
      expect(out.every((o) => o.status === 'blocked' && o.code === 'ai_disabled')).toBe(true);
      expect(h.calls).toHaveLength(0);
    });

    it('page excluded from AI', async () => {
      const h = harness();
      const out = await runAutofill(h.store, { page: row({ aiExcluded: true }), actorUid: 'u1', provider: fakeProvider });
      expect(out.every((o) => o.code === 'ai_excluded')).toBe(true);
      expect(h.calls).toHaveLength(0);
      // The reason is left on the row, without a value.
      expect(h.writes.every((w) => w.value === undefined && !!w.meta.error)).toBe(true);
    });

    it('exclusion inherited from an ancestor', async () => {
      const h = harness({ docs: { ws_pages: { container: { id: 'container', aiExcluded: true } } } });
      const out = await runAutofill(h.store, { page: row(), actorUid: 'u1', provider: fakeProvider });
      expect(out.every((o) => o.code === 'ai_excluded')).toBe(true);
      expect(h.calls).toHaveLength(0);
    });

    it('teamspace AI off', async () => {
      const h = harness({ docs: { ws_teamspaces: { ts1: { aiEnabled: false } } } });
      const out = await runAutofill(h.store, { page: row(), actorUid: 'u1', provider: fakeProvider });
      expect(out.every((o) => o.code === 'ai_teamspace_off')).toBe(true);
      expect(h.calls).toHaveLength(0);
    });

    it('a person without view access', async () => {
      const h = harness();
      const out = await runAutofill(h.store, { page: row(), actorUid: 'u2', principals: ['user:u2'], provider: fakeProvider });
      expect(out.every((o) => o.code === 'ai_no_access')).toBe(true);
      expect(h.calls).toHaveLength(0);
      expect(h.writes).toHaveLength(0);
    });

    it('trashed row', async () => {
      const h = harness();
      const out = await runAutofill(h.store, { page: row({ deletedAt: '2026-12-02T00:00:00Z' }), actorUid: 'u1', provider: fakeProvider });
      expect(out.every((o) => o.code === 'ai_deleted')).toBe(true);
      expect(h.calls).toHaveLength(0);
    });

    it('monthly limit reached (member or workspace)', async () => {
      const member = harness({ usage: { userTokens: DEFAULT_AI_LIMITS.userMonthlyTokens, workspaceTokens: 0 } });
      const out = await runAutofill(member.store, { page: row(), actorUid: 'u1', provider: fakeProvider });
      expect(out.every((o) => o.code === 'ai_limit')).toBe(true);
      expect(member.calls).toHaveLength(0);

      const ws = harness({ usage: { userTokens: 0, workspaceTokens: DEFAULT_AI_LIMITS.workspaceMonthlyTokens } });
      const out2 = await runAutofill(ws.store, { page: row(), actorUid: null, provider: fakeProvider });
      expect(out2.every((o) => o.code === 'ai_limit')).toBe(true);
      expect(ws.calls).toHaveLength(0);
    });
  });

  it('a classify property without options reports a config error instead of calling the model', async () => {
    const h = harness();
    const db2 = { ...database, properties: { ...database.properties, kind: { ...kind, options: [] } } } as Database;
    const out = await runAutofill(h.store, { page: row(), database: db2, actorUid: 'u1', provider: fakeProvider, propertyIds: ['kind'] });
    expect(out[0]).toMatchObject({ status: 'error', code: 'ai_config' });
    expect(h.calls).toHaveLength(0);
  });
});
