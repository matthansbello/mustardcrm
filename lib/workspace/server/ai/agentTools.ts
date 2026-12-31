import 'server-only';
/**
 * Workspace agent tools for route handlers (notionprd.md §9.2.6). Implements the ports of
 * lib/workspace/core/ai/agent.ts with the caller's own permissions:
 *
 *  - host.read     → searchPages / readPage / queryDatabase (view permission + AI access);
 *  - host.propose  → validation + permission checks + preview, NO writes;
 *  - executor      → the confirmed write, re-checking everything at confirmation time, with
 *                    undo data (trash created pages/rows, restore previous property values,
 *                    remove appended blocks / restore the pre-edit version, delete the event);
 *  - store         → ws_ai_actions (server-only) with transactional status transitions.
 */
import * as Y from 'yjs';
import { afterContentSaved } from '@/lib/workspace/core/afterSave';
import { coreEnvFromProcess, recordAudit } from '@/lib/workspace/core/records';
import { AI_BLOCK_MESSAGE } from '@/lib/workspace/core/ai';
import { ydocLines } from '@/lib/workspace/core/ai/chunk';
import {
  AgentActionError,
  type AgentActionRecord,
  type AgentActionStatus,
  type AgentActionStore,
  type AgentArgs,
  type AgentAuditSink,
  type AgentBlock,
  type AgentExecutor,
  type AgentPreview,
  type AgentToolHost,
  type AgentUndo,
  type PreviewBlock,
  type ReadToolName,
  type WriteToolName,
} from '@/lib/workspace/core/ai/agent';
import { matchMember, type MemberLike } from '@/lib/workspace/core/ai/meetingNotes';
import { COLLECTIONS, YDOC_FRAGMENT } from '@/lib/workspace/shared/config';
import { sanitizeValue } from '@/lib/workspace/shared/propertyValues';
import { getRowValue, makeContext, optionsOf, runQuery, valueToText } from '@/lib/workspace/shared/query';
import type { Database, FilterCondition, FilterGroup, FilterOperator, Page, PropertyDef, PropertyValue, RowRecord, WorkspaceMember } from '@/lib/workspace/shared/types';
import { HttpError, nowIso, type WsContext } from '../context';
import { loadSnapshot, mergeUpdate, wsBucket } from '../content';
import { loadVersionState, snapshotVersion } from '../collab';
import { assertCanEdit, createPage, createRows, loadPage, trashPage } from '../pages';
import { searchPages } from '../search';
import { appendBlocks, type ImportedBlock } from '../google/blocks';
import { deleteEvent, insertEvent } from '../google/calendar';
import { token as googleToken } from '../google/workspaceOps';
import { loadPageForAi } from './content';
import type { AiGuard } from './guard';

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_QUERY_ROWS = 2000;

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

export function agentBlockToImported(b: AgentBlock): ImportedBlock {
  const content = b.text ? [{ text: b.text }] : [];
  switch (b.type) {
    case 'heading1':
    case 'heading2':
    case 'heading3':
      return { type: 'heading', props: { level: Number(b.type.slice(-1)) }, content };
    case 'bullet':
      return { type: 'bulletListItem', content };
    case 'numbered':
      return { type: 'numberedListItem', content };
    case 'todo':
      return { type: 'checkListItem', props: { checked: !!b.checked }, content };
    case 'quote':
      return { type: 'quote', content };
    case 'code':
      return { type: 'codeBlock', props: { language: 'text' }, content };
    case 'divider':
      return { type: 'divider' };
    default:
      return { type: 'paragraph', content };
  }
}

const previewBlocks = (blocks: AgentBlock[]): PreviewBlock[] => blocks.slice(0, 60).map((b) => ({ type: b.type, text: b.text ?? '' }));

function rootGroup(doc: Y.Doc): Y.XmlElement | null {
  const root = doc.getXmlFragment(YDOC_FRAGMENT).get(0);
  return root instanceof Y.XmlElement && root.nodeName === 'blockGroup' ? root : null;
}

const containerIds = (doc: Y.Doc): string[] =>
  (rootGroup(doc)?.toArray() ?? []).map((n) => (n instanceof Y.XmlElement ? String(n.getAttribute('id') ?? '') : '')).filter(Boolean);

async function loadDoc(ctx: WsContext, pageId: string): Promise<Y.Doc> {
  const { state } = await loadSnapshot(ctx, pageId);
  const doc = new Y.Doc();
  if (state.byteLength) Y.applyUpdate(doc, state);
  return doc;
}

/** Apply a local mutation of the page's Y.Doc as an incremental update, then refresh derived data. */
async function mutateContent(ctx: WsContext, page: Page, mutate: (doc: Y.Doc) => void): Promise<Y.Doc> {
  const doc = await loadDoc(ctx, page.id);
  const sv = Y.encodeStateVector(doc);
  mutate(doc);
  const merged = await mergeUpdate(ctx, page.id, Y.encodeStateAsUpdate(doc, sv));
  if (merged.changed) await afterContentSaved(coreEnvFromProcess(ctx.db), wsBucket(ctx), { page, uid: ctx.uid, doc: merged.doc, state: merged.state });
  return doc;
}

// ---------------------------------------------------------------------------
// Permission helpers (same checks as the normal APIs + AI access)
// ---------------------------------------------------------------------------

async function aiCheck(guard: Pick<AiGuard, 'access'>, page: Page) {
  const blocked = await guard.access.check(page);
  if (blocked === 'no_access') throw new HttpError(404, 'Page not found.', 'not_found');
  if (blocked) throw new HttpError(403, AI_BLOCK_MESSAGE[blocked], `ai_${blocked}`);
}

export async function editablePage(ctx: WsContext, guard: Pick<AiGuard, 'access'>, pageId: string): Promise<Page> {
  const page = await loadPage(ctx, pageId);
  await aiCheck(guard, page);
  assertCanEdit(ctx, page);
  if (page.deletedAt) throw new HttpError(409, 'That page is in the trash.', 'trashed');
  if (page.archivedAt) throw new HttpError(409, 'That page is archived.', 'archived');
  if (page.locked) throw new HttpError(423, 'That page is locked.', 'locked');
  return page;
}

export async function loadDatabase(ctx: WsContext, guard: Pick<AiGuard, 'access'>, databaseId: string, mode: 'view' | 'edit'): Promise<{ database: Database; container: Page }> {
  if (!SAFE_ID.test(databaseId)) throw new HttpError(404, 'Database not found.', 'not_found');
  const snap = await ctx.db.collection(COLLECTIONS.databases).doc(databaseId).get();
  const database = snap.exists ? ({ ...(snap.data() as Database), id: snap.id } as Database) : null;
  if (!database || database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  const container = await loadPage(ctx, database.containerPageId);
  await aiCheck(guard, container);
  if (mode === 'edit') assertCanEdit(ctx, container);
  return { database, container };
}

export async function loadMembers(ctx: WsContext): Promise<MemberLike[]> {
  const snap = await ctx.db.collection(COLLECTIONS.members).where('workspaceId', '==', ctx.workspaceId).where('status', '==', 'active').limit(1000).get();
  return snap.docs.map((d) => d.data() as WorkspaceMember).map((m) => ({ uid: m.uid, displayName: m.displayName || m.email, email: m.email }));
}

function findProperty(database: Database, nameOrId: string): PropertyDef | null {
  const props = Object.values(database.properties || {});
  const n = nameOrId.trim().toLowerCase();
  return database.properties[nameOrId] ?? props.find((p) => p.name.trim().toLowerCase() === n) ?? null;
}

const READONLY = new Set(['title', 'formula', 'rollup', 'created_time', 'created_by', 'last_edited_time', 'last_edited_by', 'unique_id', 'button', 'ai_autofill']);

/** Property NAME → value (as the model writes it) → sanitized values keyed by property id. */
export function resolveRowProperties(database: Database, input: Record<string, unknown> | undefined, members: MemberLike[]): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  for (const [key, raw] of Object.entries(input ?? {})) {
    const prop = findProperty(database, key);
    if (!prop) throw new HttpError(400, `Unknown property “${key}”. Available: ${Object.values(database.properties).map((p) => p.name).join(', ')}.`, 'bad_request');
    if (READONLY.has(prop.type)) throw new HttpError(400, `“${prop.name}” can't be set.`, 'bad_request');
    let value = raw;
    if (prop.type === 'person' && raw !== null) {
      const items = (Array.isArray(raw) ? raw : String(raw).split(',')).map((v) => String(v).trim()).filter(Boolean);
      value = items.map((v) => members.find((m) => m.uid === v)?.uid ?? matchMember(v, members)?.uid).filter((u): u is string => !!u);
      if ((value as string[]).length !== items.length) throw new HttpError(400, `Couldn't match everyone in “${prop.name}” to a workspace member (${items.join(', ')}).`, 'bad_request');
    }
    const clean = sanitizeValue(prop, value);
    if (clean === undefined) throw new HttpError(400, `“${String(raw).slice(0, 80)}” isn't a valid value for “${prop.name}”.`, 'bad_request');
    out[prop.id] = clean;
  }
  return out;
}

function textOf(database: Database, propId: string, value: unknown, members: MemberLike[]): string {
  const prop = database.properties[propId];
  if (!prop || value === null || value === undefined) return '';
  return valueToText(value, prop, { userName: (u) => members.find((m) => m.uid === u)?.displayName ?? 'Member' });
}

const rowRecord = (p: Page): RowRecord => ({
  id: p.id,
  title: p.title,
  properties: p.properties || {},
  createdAt: p.createdAt,
  createdBy: p.createdBy,
  lastEditedAt: p.lastEditedAt,
  lastEditedBy: p.lastEditedBy,
  rowNumber: p.rowNumber,
  sortKey: p.sortKey,
});

function eventTimes(start: string, end: string | undefined, timeZone: string) {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (day.test(start)) {
    const next = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const endDay = end && day.test(end) ? next(end) : next(start); // Google's all-day end is exclusive.
    return { start: { date: start }, end: { date: endDay } };
  }
  if (Number.isNaN(Date.parse(start))) throw new HttpError(400, 'The event start must be an ISO date or date-time.', 'bad_request');
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(start);
  let endValue = end;
  if (!endValue || Number.isNaN(Date.parse(endValue))) {
    // +1 hour, keeping the same (zoned or local) notation.
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(start);
    if (hasZone || !m) endValue = new Date(Date.parse(start) + 3_600_000).toISOString();
    else endValue = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 1, +m[5])).toISOString().slice(0, 16);
  }
  return { start: { dateTime: start, ...(hasZone ? {} : { timeZone }) }, end: { dateTime: endValue, ...(/([zZ]|[+-]\d{2}:?\d{2})$/.test(endValue) ? {} : { timeZone }) } };
}

// ---------------------------------------------------------------------------
// Host: read tools + proposals
// ---------------------------------------------------------------------------

export function createAgentHost(ctx: WsContext, guard: AiGuard): AgentToolHost {
  let membersCache: Promise<MemberLike[]> | null = null;
  const members = () => (membersCache ??= loadMembers(ctx));

  async function read(name: ReadToolName, rawArgs: unknown): Promise<unknown> {
    if (name === 'searchPages') {
      const args = rawArgs as AgentArgs<'searchPages'>;
      const hits = await searchPages(ctx, args.query, { limit: Math.min(20, (args.limit ?? 10) * 2) });
      const snaps = hits.length ? await ctx.db.getAll(...hits.map((h) => ctx.db.collection(COLLECTIONS.pages).doc(h.id))) : [];
      const out = [];
      for (const [i, s] of snaps.entries()) {
        const page = s.exists ? ({ ...(s.data() as Page), id: s.id } as Page) : null;
        if (!page || (await guard.access.check(page))) continue; // AI-excluded pages are invisible to the agent.
        const h = hits[i];
        out.push({ pageId: h.id, title: h.title, path: h.path.join(' / '), snippet: h.snippet, isDatabase: h.isDatabaseContainer, databaseId: page.containedDatabaseId ?? null, isRowOf: h.databaseId });
        if (out.length >= (args.limit ?? 10)) break;
      }
      return { results: out };
    }
    if (name === 'readPage') {
      const args = rawArgs as AgentArgs<'readPage'>;
      const content = await loadPageForAi(ctx, guard, args.pageId);
      return {
        pageId: content.page.id,
        title: content.page.title || 'Untitled',
        isDatabase: !!content.page.isDatabaseContainer,
        databaseId: content.page.containedDatabaseId ?? null,
        isRowOf: content.page.databaseId ?? null,
        text: content.text.slice(0, 20_000),
      };
    }
    // queryDatabase
    const args = rawArgs as AgentArgs<'queryDatabase'>;
    const { database } = await loadDatabase(ctx, guard, args.databaseId, 'view');
    const snap = await ctx.db
      .collection(COLLECTIONS.pages)
      .where('workspaceId', '==', ctx.workspaceId)
      .where('databaseId', '==', database.id)
      .where('deletedAt', '==', null)
      .limit(MAX_QUERY_ROWS)
      .get();
    const rows: Page[] = [];
    for (const d of snap.docs) {
      const p = { ...(d.data() as Page), id: d.id } as Page;
      if (p.isTemplate || (await guard.access.check(p))) continue;
      rows.push(p);
    }
    const people = await members();
    const children: FilterCondition[] = [];
    for (const [i, c] of (args.conditions ?? []).entries()) {
      const prop = findProperty(database, c.property);
      if (!prop) throw new HttpError(400, `Unknown property “${c.property}”.`, 'bad_request');
      let value = c.value;
      const options = optionsOf(prop);
      if (options.length && typeof value === 'string') value = options.find((o) => o.name.toLowerCase() === value!.toString().toLowerCase())?.id ?? value;
      if (prop.type === 'person' && typeof value === 'string') value = matchMember(value, people)?.uid ?? value;
      children.push({ kind: 'condition', id: `c${i}`, propertyId: prop.id, operator: c.operator as FilterOperator, value });
    }
    const filter: FilterGroup | null = children.length ? { kind: 'group', id: 'root', conjunction: args.match === 'any' ? 'or' : 'and', children } : null;
    const sortProp = args.sortBy ? findProperty(database, args.sortBy) : null;
    const qctx = makeContext({ currentUserId: ctx.uid, timezone: guard.timeZone, userName: (u) => people.find((m) => m.uid === u)?.displayName ?? 'Member' });
    const result = runQuery({
      rows: rows.map(rowRecord),
      schema: database.properties,
      filter,
      sorts: sortProp ? [{ propertyId: sortProp.id, direction: args.sortDirection ?? 'asc' }] : null,
      search: args.search ?? null,
      ctx: qctx,
    });
    const props = (database.propertyOrder || []).map((id) => database.properties[id]).filter((p): p is PropertyDef => !!p && p.type !== 'button');
    return {
      database: {
        id: database.id,
        title: database.title,
        properties: props.map((p) => ({ name: p.name, type: p.type, options: optionsOf(p).map((o) => o.name) })),
      },
      total: result.length,
      rows: result.slice(0, args.limit ?? 25).map((r) => ({
        rowId: r.id,
        title: r.title || 'Untitled',
        values: Object.fromEntries(props.filter((p) => p.type !== 'title').map((p) => [p.name, valueToText(getRowValue(r, p), p, qctx)]).filter(([, v]) => v)),
      })),
    };
  }

  async function propose(name: WriteToolName, rawArgs: unknown): Promise<{ summary: string; preview: AgentPreview }> {
    switch (name) {
      case 'createPage': {
        const args = rawArgs as AgentArgs<'createPage'>;
        let parentLabel = 'Private pages';
        if (args.parentPageId) {
          const parent = await editablePage(ctx, guard, args.parentPageId);
          if (parent.isDatabaseContainer || parent.databaseId) throw new HttpError(400, 'Use createRows to add rows to a database.', 'bad_request');
          parentLabel = parent.title || 'Untitled';
        }
        return { summary: `Create page “${args.title}” in ${parentLabel}`, preview: { kind: 'page', parentLabel, title: args.title, blocks: previewBlocks(args.blocks ?? []) } };
      }
      case 'updateBlocks': {
        const args = rawArgs as AgentArgs<'updateBlocks'>;
        const page = await editablePage(ctx, guard, args.pageId);
        const before = args.mode === 'replace' ? ydocLines(await loadDoc(ctx, page.id)).slice(0, 60).map((l) => ({ type: l.heading ? `heading${l.heading}` : 'paragraph', text: l.text })) : [];
        return {
          summary: `${args.mode === 'replace' ? 'Replace the content of' : `Add ${args.blocks.length} block${args.blocks.length === 1 ? '' : 's'} to`} “${page.title || 'Untitled'}”`,
          preview: { kind: 'blocks', pageId: page.id, pageTitle: page.title || 'Untitled', mode: args.mode, before, after: previewBlocks(args.blocks) },
        };
      }
      case 'createRows': {
        const args = rawArgs as AgentArgs<'createRows'>;
        const { database } = await loadDatabase(ctx, guard, args.databaseId, 'edit');
        const people = await members();
        const rows = args.rows.map((r) => {
          const values = resolveRowProperties(database, r.properties, people);
          return { title: r.title, fields: Object.entries(values).map(([id, v]) => ({ name: database.properties[id]?.name ?? id, value: textOf(database, id, v, people) })) };
        });
        return { summary: `Create ${rows.length} row${rows.length === 1 ? '' : 's'} in “${database.title || 'Untitled database'}”`, preview: { kind: 'rows', databaseId: database.id, databaseTitle: database.title, rows } };
      }
      case 'updateRows': {
        const args = rawArgs as AgentArgs<'updateRows'>;
        const { database } = await loadDatabase(ctx, guard, args.databaseId, 'view');
        const people = await members();
        const rows = [];
        for (const u of args.updates) {
          const row = await editablePage(ctx, guard, u.rowId);
          if (row.databaseId !== database.id) throw new HttpError(400, `Row ${u.rowId} is not in this database.`, 'bad_request');
          const values = resolveRowProperties(database, u.properties, people);
          const fields = Object.entries(values).map(([id, v]) => ({ name: database.properties[id]?.name ?? id, before: textOf(database, id, row.properties?.[id], people), after: textOf(database, id, v, people) }));
          if (u.title !== undefined && u.title !== row.title) fields.unshift({ name: 'Title', before: row.title, after: u.title });
          rows.push({ rowId: row.id, title: row.title || 'Untitled', fields });
        }
        const n = rows.length;
        return { summary: `Update ${n} row${n === 1 ? '' : 's'} in “${database.title || 'Untitled database'}”`, preview: { kind: 'properties', databaseId: database.id, databaseTitle: database.title, rows } };
      }
      case 'createCalendarEvent': {
        const args = rawArgs as AgentArgs<'createCalendarEvent'>;
        if (ctx.member?.role === 'guest') throw new HttpError(403, 'Guests can’t use Google integrations.', 'forbidden');
        const integration = await ctx.db.collection(COLLECTIONS.integrations).doc(`${ctx.uid}_google`).get();
        const features = (integration.get('features') as string[] | undefined) ?? [];
        if (!integration.exists || integration.get('status') === 'revoked' || !features.includes('calendar')) {
          throw new HttpError(409, 'Connect Google Calendar in Settings → Integrations first.', 'google_not_connected');
        }
        const times = eventTimes(args.start, args.end, guard.timeZone);
        const end = times.end.date ?? times.end.dateTime ?? null;
        return {
          summary: `Add “${args.title}” to your Google Calendar`,
          preview: { kind: 'event', title: args.title, start: args.start, end: args.end ?? end, description: args.description ?? '', attendees: args.attendees ?? [], calendarId: args.calendarId || 'primary' },
        };
      }
    }
  }

  return { read, propose };
}

// ---------------------------------------------------------------------------
// Executor: confirmed writes + undo
// ---------------------------------------------------------------------------

export function createAgentExecutor(ctx: WsContext, guard: Pick<AiGuard, 'access' | 'timeZone'>): AgentExecutor {
  return {
    async execute(rec) {
      switch (rec.tool) {
        case 'createPage': {
          const args = rec.args as AgentArgs<'createPage'>;
          if (args.parentPageId) await editablePage(ctx, guard, args.parentPageId);
          const { page } = await createPage(ctx, { parent: args.parentPageId ? { type: 'page', id: args.parentPageId } : { type: 'private' }, kind: 'page', title: args.title });
          if (!page) throw new HttpError(500, 'The page could not be created.', 'failed');
          if (args.blocks?.length) await mutateContent(ctx, page, (doc) => appendBlocks(doc, args.blocks!.map(agentBlockToImported)));
          return { result: { pageId: page.id, url: `/w/${ctx.workspaceId}/p/${page.id}` }, undo: { type: 'trash_pages', pageIds: [page.id] }, targetId: page.id, targetTitle: page.title };
        }
        case 'updateBlocks': {
          const args = rec.args as AgentArgs<'updateBlocks'>;
          const page = await editablePage(ctx, guard, args.pageId);
          // Version history first, so the edit can always be undone from the History panel too.
          const version = await snapshotVersion(ctx, page.id, 'Before AI agent edit');
          let inserted: string[] = [];
          await mutateContent(ctx, page, (doc) => {
            doc.transact(() => {
              const before = new Set(containerIds(doc));
              const root = rootGroup(doc);
              if (args.mode === 'replace' && root && root.length) root.delete(0, root.length);
              appendBlocks(doc, args.blocks.map(agentBlockToImported));
              inserted = containerIds(doc).filter((id) => !before.has(id) || args.mode === 'replace');
            });
          });
          return {
            result: { pageId: page.id, url: `/w/${ctx.workspaceId}/p/${page.id}`, versionId: version?.id ?? null, blocks: inserted.length },
            undo: { type: 'restore_content', pageId: page.id, versionId: version?.id ?? null, insertedBlockIds: inserted, mode: args.mode },
            targetId: page.id,
            targetTitle: page.title,
          };
        }
        case 'createRows': {
          const args = rec.args as AgentArgs<'createRows'>;
          const { database } = await loadDatabase(ctx, guard, args.databaseId, 'edit');
          const people = await loadMembers(ctx);
          const rows = args.rows.map((r) => ({ title: r.title, properties: resolveRowProperties(database, r.properties, people) }));
          const { ids } = await createRows(ctx, database.id, rows);
          return { result: { databaseId: database.id, ids }, undo: { type: 'trash_pages', pageIds: ids }, targetId: database.containerPageId, targetTitle: database.title };
        }
        case 'updateRows': {
          const args = rec.args as AgentArgs<'updateRows'>;
          const { database } = await loadDatabase(ctx, guard, args.databaseId, 'view');
          const people = await loadMembers(ctx);
          const prepared = [];
          // Validate everything before writing anything.
          for (const u of args.updates) {
            const row = await editablePage(ctx, guard, u.rowId);
            if (row.databaseId !== database.id) throw new HttpError(400, `Row ${u.rowId} is not in this database.`, 'bad_request');
            prepared.push({ row, values: resolveRowProperties(database, u.properties, people), title: u.title });
          }
          const now = nowIso();
          const batch = ctx.db.batch();
          const undoRows: Extract<AgentUndo, { type: 'restore_properties' }>['rows'] = [];
          for (const { row, values, title } of prepared) {
            const patch: Record<string, unknown> = { updatedAt: now, updatedBy: ctx.uid, lastEditedAt: now, lastEditedBy: ctx.uid };
            const previous: Record<string, unknown> = {};
            for (const [id, v] of Object.entries(values)) {
              patch[`properties.${id}`] = v;
              previous[id] = row.properties?.[id] ?? null;
            }
            if (title !== undefined) patch.title = title.trim().slice(0, 2000);
            batch.update(ctx.db.collection(COLLECTIONS.pages).doc(row.id), patch);
            undoRows.push({ rowId: row.id, ...(title !== undefined ? { title: row.title } : {}), properties: previous });
          }
          await batch.commit();
          return { result: { databaseId: database.id, ids: prepared.map((p) => p.row.id) }, undo: { type: 'restore_properties', rows: undoRows }, targetId: database.containerPageId, targetTitle: database.title };
        }
        case 'createCalendarEvent': {
          const args = rec.args as AgentArgs<'createCalendarEvent'>;
          const access = await googleToken(ctx, 'calendar');
          const calendarId = args.calendarId || 'primary';
          const times = eventTimes(args.start, args.end, guard.timeZone);
          const event = await insertEvent(
            access,
            calendarId,
            {
              summary: args.title,
              description: args.description ?? '',
              ...times,
              ...(args.attendees?.length ? { attendees: args.attendees.map((email) => ({ email })) } : {}),
              extendedProperties: { private: { mustardWorkspace: ctx.workspaceId, mustardAgentAction: rec.id } },
            },
            'none'
          );
          return { result: { eventId: event.id, htmlLink: event.htmlLink ?? null, calendarId }, undo: { type: 'delete_event', calendarId, eventId: event.id }, targetId: null, targetTitle: args.title };
        }
      }
    },

    async undo(rec) {
      const undo = rec.undo;
      if (!undo) throw new AgentActionError(409, 'This change can’t be undone.', 'conflict');
      switch (undo.type) {
        case 'trash_pages':
          for (const id of undo.pageIds) await trashPage(ctx, id);
          return;
        case 'restore_properties': {
          const now = nowIso();
          const batch = ctx.db.batch();
          for (const r of undo.rows) {
            const row = await loadPage(ctx, r.rowId);
            assertCanEdit(ctx, row);
            const patch: Record<string, unknown> = { updatedAt: now, updatedBy: ctx.uid, lastEditedAt: now, lastEditedBy: ctx.uid };
            for (const [id, v] of Object.entries(r.properties)) patch[`properties.${id}`] = v;
            if (r.title !== undefined) patch.title = r.title;
            batch.update(ctx.db.collection(COLLECTIONS.pages).doc(row.id), patch);
          }
          await batch.commit();
          return;
        }
        case 'restore_content': {
          const page = await loadPage(ctx, undo.pageId);
          assertCanEdit(ctx, page);
          if (page.locked) throw new HttpError(423, 'Unlock the page first.', 'locked');
          if (undo.mode === 'append') {
            // Remove only the blocks the agent added; later edits by people are kept.
            const ids = new Set(undo.insertedBlockIds);
            await mutateContent(ctx, page, (doc) => {
              const root = rootGroup(doc);
              if (!root) return;
              doc.transact(() => {
                for (let i = root.length - 1; i >= 0; i--) {
                  const n = root.get(i);
                  if (n instanceof Y.XmlElement && ids.has(String(n.getAttribute('id') ?? ''))) root.delete(i, 1);
                }
              });
            });
            return;
          }
          if (!undo.versionId) throw new HttpError(409, 'No saved version to restore. Use the page history.', 'conflict');
          // Replace: put back the content saved just before the edit.
          const old = new Y.Doc();
          Y.applyUpdate(old, await loadVersionState(ctx, page.id, undo.versionId));
          await snapshotVersion(ctx, page.id, 'Before undoing AI agent edit');
          await mutateContent(ctx, page, (doc) => {
            doc.transact(() => {
              const fragment = doc.getXmlFragment(YDOC_FRAGMENT);
              if (fragment.length) fragment.delete(0, fragment.length);
              const src = old.getXmlFragment(YDOC_FRAGMENT).toArray();
              fragment.insert(0, src.map((n) => (n as Y.XmlElement | Y.XmlText).clone()));
            });
          });
          return;
        }
        case 'delete_event': {
          const access = await googleToken(ctx, 'calendar');
          await deleteEvent(access, undo.calendarId, undo.eventId);
          return;
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Store + audit
// ---------------------------------------------------------------------------

export function firestoreActionStore(ctx: WsContext): AgentActionStore {
  const col = ctx.db.collection(COLLECTIONS.aiActions);
  return {
    async create(rec) {
      await col.doc(rec.id).set(JSON.parse(JSON.stringify(rec)));
    },
    async get(id) {
      if (!SAFE_ID.test(id)) return null;
      const snap = await col.doc(id).get();
      return snap.exists ? (snap.data() as AgentActionRecord) : null;
    },
    async transition(id, from: AgentActionStatus[], to, patch = {}) {
      return ctx.db.runTransaction(async (tx) => {
        const ref = col.doc(id);
        const snap = await tx.get(ref);
        const rec = snap.exists ? (snap.data() as AgentActionRecord) : null;
        if (!rec || !from.includes(rec.status)) return null;
        const next = { ...rec, ...patch, status: to };
        tx.set(ref, JSON.parse(JSON.stringify(next)));
        return next;
      });
    },
  };
}

export function auditSink(ctx: WsContext): AgentAuditSink {
  return (entry) => recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: entry.action, targetId: entry.targetId, targetTitle: entry.targetTitle, details: entry.details });
}
