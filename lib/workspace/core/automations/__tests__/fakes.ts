/**
 * In-memory AutomationStore and IntegrationPorts for engine tests.
 */
import type { IntegrationPorts } from '../../ports';
import type { NotifyInput } from '../../records';
import { computeAcl, flattenAcl, memberToken } from '../../../shared/permissions';
import type { Automation, AutomationAction, AutomationTrigger, Database, Page, PageAcl, PropertyDef, PropertyValue } from '../../../shared/types';
import type { AutomationRunRecord, AutomationStore, CreateRowInput, MemberInfo, PagePatch, WriteMeta } from '../store';

export const WS = 'ws1';
export const NOW = new Date('2026-03-10T10:00:00.000Z'); // 11:00 in Africa/Lagos (UTC+1)

export function member(uid: string, extra: Partial<MemberInfo> = {}): MemberInfo {
  return { uid, email: `${uid}@example.com`, displayName: uid.toUpperCase(), role: 'member', status: 'active', principals: [uid, memberToken(WS)], ...extra };
}

const props = (list: PropertyDef[]) => Object.fromEntries(list.map((p) => [p.id, p]));

export function makeDatabase(id: string, containerPageId: string, extra: PropertyDef[] = []): Database {
  const list: PropertyDef[] = [
    { id: 'title', name: 'Name', type: 'title' },
    { id: 'status', name: 'Status', type: 'select', options: [{ id: 'todo', name: 'To do', color: 'gray' }, { id: 'done', name: 'Done', color: 'green' }] },
    { id: 'owner', name: 'Owner', type: 'person', allowMultiple: true },
    { id: 'due', name: 'Due', type: 'date', includeTime: false, dateFormat: 'short' },
    { id: 'notes', name: 'Notes', type: 'text' },
    { id: 'done', name: 'Done?', type: 'checkbox' },
    { id: 'count', name: 'Count', type: 'number', format: 'number' },
    { id: 'rel', name: 'Related', type: 'relation', targetDatabaseId: 'db2', twoWay: false },
    { id: 'btn', name: 'Complete', type: 'button', actions: [] },
    ...extra,
  ];
  return {
    id,
    workspaceId: WS,
    containerPageId,
    inline: false,
    title: id === 'db1' ? 'Tasks' : 'Projects',
    description: '',
    properties: props(list),
    propertyOrder: list.map((p) => p.id),
    titlePropertyId: 'title',
    rowCount: 0,
    rowCounter: 0,
    createdAt: NOW.toISOString(),
    createdBy: 'alice',
    updatedAt: NOW.toISOString(),
    updatedBy: 'alice',
  };
}

export function makePage(id: string, extra: Partial<Page> = {}, acl: PageAcl = { owners: ['alice'], editors: [memberToken(WS)], commenters: [], viewers: [] }): Page {
  const t = NOW.toISOString();
  return {
    id,
    workspaceId: WS,
    teamspaceId: null,
    parentType: 'database',
    parentId: 'db1',
    ancestorIds: ['c1'],
    sortKey: 'a0',
    title: id,
    icon: null,
    cover: null,
    databaseId: 'db1',
    properties: {},
    computed: {},
    isDatabaseContainer: false,
    ydocRef: id,
    plainTextPreview: '',
    linkedPageIds: [],
    mentionedUserIds: [],
    acl,
    ...flattenAcl(acl),
    explicitPermissions: [],
    inheritPermissions: true,
    publicShare: { enabled: false, allowDuplicate: false, indexable: false },
    locked: false,
    archivedAt: null,
    deletedAt: null,
    createdAt: t,
    createdBy: 'alice',
    updatedAt: t,
    updatedBy: 'alice',
    lastEditedAt: t,
    lastEditedBy: 'alice',
    ...extra,
  };
}

export function makeAutomation(id: string, trigger: AutomationTrigger, actions: AutomationAction[], extra: Partial<Automation> = {}): Automation {
  return {
    id,
    workspaceId: WS,
    databaseId: 'db1',
    containerPageId: 'c1',
    name: `Automation ${id}`,
    enabled: true,
    trigger,
    conditions: null,
    actions,
    runCount: 0,
    lastRunAt: null,
    lastError: null,
    createdAt: NOW.toISOString(),
    createdBy: 'alice',
    updatedAt: NOW.toISOString(),
    updatedBy: 'alice',
    ...extra,
  };
}

export class FakeStore implements AutomationStore {
  databases = new Map<string, Database>();
  pages = new Map<string, Page>();
  members = new Map<string, MemberInfo>();
  runs: AutomationRunRecord[] = [];
  results: { automationId: string; at: string; error: string | null }[] = [];
  notifications: NotifyInput[] = [];
  writes: { pageId: string; patch: PagePatch; meta: WriteMeta }[] = [];
  created: { input: CreateRowInput; meta: WriteMeta; page: Page }[] = [];
  duplicated: { source: string; page: Page; meta: WriteMeta }[] = [];
  timezone = 'Africa/Lagos';
  /** Called after every page write (simulates the Firestore trigger in loop tests). */
  onWrite: ((before: Page, after: Page) => Promise<void>) | null = null;
  private seq = 0;

  constructor() {
    const acl: PageAcl = { owners: ['alice'], editors: [memberToken(WS)], commenters: [], viewers: [] };
    this.pages.set('c1', makePage('c1', { databaseId: null, parentType: 'workspace', parentId: null, ancestorIds: [], isDatabaseContainer: true, containedDatabaseId: 'db1' }, acl));
    this.pages.set('c2', makePage('c2', { databaseId: null, parentType: 'workspace', parentId: null, ancestorIds: [], isDatabaseContainer: true, containedDatabaseId: 'db2' }, acl));
    this.databases.set('db1', makeDatabase('db1', 'c1'));
    this.databases.set('db2', makeDatabase('db2', 'c2'));
    for (const uid of ['alice', 'bob', 'carol']) this.members.set(uid, member(uid));
  }

  addRow(id: string, extra: Partial<Page> = {}, acl?: PageAcl): Page {
    const page = makePage(id, extra, acl);
    this.pages.set(id, page);
    return page;
  }

  async getDatabase(id: string) {
    return this.databases.get(id) ?? null;
  }
  async getPage(id: string) {
    return this.pages.get(id) ?? null;
  }
  async getPages(ids: string[]) {
    return ids.map((id) => this.pages.get(id)).filter((p): p is Page => !!p);
  }
  async listRows(databaseId: string, limit: number) {
    return [...this.pages.values()].filter((p) => p.databaseId === databaseId && !p.deletedAt && !p.isTemplate).slice(0, limit);
  }
  async getMembers(_ws: string, uids: string[]) {
    return uids.map((u) => this.members.get(u)).filter((m): m is MemberInfo => !!m);
  }
  async getWorkspaceTimezone() {
    return this.timezone;
  }
  async updatePage(page: Page, patch: PagePatch, meta: WriteMeta) {
    const before = this.pages.get(page.id)!;
    const after: Page = {
      ...before,
      title: patch.title ?? before.title,
      archivedAt: patch.archivedAt !== undefined ? patch.archivedAt : before.archivedAt,
      properties: { ...before.properties, ...(patch.properties || {}) },
      updatedBy: meta.actor,
      updatedAt: meta.now,
      automationDepth: meta.depth,
    };
    this.pages.set(page.id, after);
    this.writes.push({ pageId: page.id, patch, meta });
    if (this.onWrite) await this.onWrite(before, after);
  }
  async createRow(input: CreateRowInput, meta: WriteMeta) {
    const id = `new${++this.seq}`;
    const template = input.templateId ? this.pages.get(input.templateId) : undefined;
    const acl = computeAcl([], true, input.container.acl);
    const page = makePage(
      id,
      {
        databaseId: input.database.id,
        parentId: input.database.id,
        title: input.title || template?.title || '',
        properties: { ...(template?.isTemplate ? template.properties : {}), ...input.properties } as Record<string, PropertyValue>,
        source: input.source,
        createdBy: meta.actor,
        updatedBy: meta.actor,
        automationDepth: meta.depth,
      },
      acl
    );
    this.pages.set(id, page);
    this.created.push({ input, meta, page });
    return page;
  }
  async duplicateRow(source: Page, _db: Database, _c: Page, meta: WriteMeta) {
    const page = { ...source, id: `dup${++this.seq}`, title: `${source.title} (copy)`, updatedBy: meta.actor, automationDepth: meta.depth };
    this.pages.set(page.id, page);
    this.duplicated.push({ source: source.id, page, meta });
    return page;
  }
  async notify(input: NotifyInput) {
    this.notifications.push(input);
    return input.recipientIds.length;
  }
  async saveRun(run: AutomationRunRecord) {
    this.runs.push({ ...run });
  }
  async runExists(id: string) {
    return this.runs.some((r) => r.id === id);
  }
  async recordResult(automationId: string, result: { at: string; error: string | null }) {
    this.results.push({ automationId, ...result });
  }
}

export interface FakePorts extends IntegrationPorts {
  calls: { port: string; input: unknown }[];
}

export function fakePorts(overrides: Partial<{ webhookStatus: number }> = {}): FakePorts {
  const calls: { port: string; input: unknown }[] = [];
  return {
    calls,
    chat: { sendChatMessage: async (input) => void calls.push({ port: 'chat', input }) },
    calendar: {
      upsertEvent: async (input) => {
        calls.push({ port: 'calendar', input });
        return { eventId: 'evt1' };
      },
    },
    email: { sendEmail: async (input) => void calls.push({ port: 'email', input }) },
    webhook: {
      post: async (url, body) => {
        calls.push({ port: 'webhook', input: { url, body } });
        return { status: overrides.webhookStatus ?? 200 };
      },
    },
    ai: {
      autofill: async () => {
        throw new Error('AI autofill arrives in Phase 4');
      },
    },
  };
}
