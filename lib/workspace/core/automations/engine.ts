/**
 * The automation engine (notionprd.md §3.5, §8.2): trigger matching, conditions, action
 * execution, the loop guard and run logging. Database automations, button properties and
 * button blocks all run through `executeActions`.
 *
 * Free of Google SDKs and firebase-admin: storage is the injected AutomationStore and
 * integrations are the injected IntegrationPorts, so every trigger and action is unit-tested
 * with fakes (./__tests__).
 *
 * Security model: automations run with server privileges, so each run re-checks, at run
 * time, that the people who own it (its creator and its last editor) can still edit the
 * database it belongs to and every page or database an action writes to. Buttons are owned
 * by the person who clicks them.
 */
import { DEFAULT_TIMEZONE } from '../../shared/config';
import { newId } from '../../shared/ids';
import { canEdit, canView } from '../../shared/permissions';
import { makeContext, type QueryContext } from '../../shared/query/context';
import { calendarDay, dayFromIndex, dayIndex, dayOfInstant, hasTime, safeTimeZone } from '../../shared/query/dates';
import { matchesFilter } from '../../shared/query/filter';
import type { Schema } from '../../shared/query/context';
import { cachedFormulaRow, formulaQuerySchema } from '../../shared/formula/apply';
import { conditionRowView, rowRecordOfPage } from '../formulas';
import { asDateStart, asStringArray, getRowValue, valueToText } from '../../shared/query/values';
import {
  MAX_AUTOMATION_DEPTH,
  automationActor,
  type Automation,
  type AutomationAction,
  type AutomationTrigger,
  type Database,
  type DateValue,
  type FilterGroup,
  type Page,
  type RowRecord,
} from '../../shared/types';
import type { IntegrationPorts } from '../ports';
import { nextCronRun, nextDailyRun } from './cron';
import type { AutomationRunRecord, AutomationStore, MemberInfo, WriteMeta } from './store';
import { AutomationError, pageUrl, renderTemplate, resolveValues, toRowRecord, valuesFromPayload, type ValueScope } from './values';

export { AutomationError } from './values';

export interface EngineDeps {
  store: AutomationStore;
  ports: IntegrationPorts;
  /** Absolute app URL for links in messages. */
  appUrl?: string;
  now?: () => Date;
  newId?: () => string;
}

/** Something that may start automations. */
export interface TriggerEvent {
  type: AutomationTrigger['type'];
  workspaceId: string;
  databaseId: string;
  /** The row (null for scheduled and webhook triggers). */
  page: Page | null;
  /** The row before the write (property_edited). */
  before?: Page | null;
  /** uid of whoever caused the event; `automation:{id}` for automation writes; null for webhooks / schedules. */
  actorId: string | null;
  /** Automation depth of the write that caused this event (0 for a person's edit). */
  depth: number;
  /** Inbound webhook JSON body. */
  payload?: Record<string, unknown> | null;
  /** Button property clicked (button_clicked). */
  propertyId?: string | null;
  /** Form view a row was submitted through (form_submitted). */
  viewId?: string | null;
}

/** Triggers without a row. */
export const PAGELESS_TRIGGERS: readonly AutomationTrigger['type'][] = ['scheduled', 'webhook'];
/** Actions that act on the triggering row. */
export const PAGE_ACTIONS: readonly AutomationAction['type'][] = ['set_properties', 'google_calendar_event', 'ai_autofill', 'duplicate_page', 'archive_page'];
/** Actions a button block (not tied to a row) can run. */
export const BLOCK_ACTIONS: readonly AutomationAction['type'][] = ['notify', 'add_page', 'send_email', 'webhook', 'google_chat'];

export const ACTION_LABEL: Record<AutomationAction['type'], string> = {
  set_properties: 'Edit property',
  add_page: 'Add page',
  edit_pages: 'Edit pages',
  notify: 'Send notification',
  send_email: 'Send email',
  google_chat: 'Send Google Chat message',
  google_calendar_event: 'Create calendar event',
  webhook: 'Send webhook',
  ai_autofill: 'AI autofill',
  duplicate_page: 'Duplicate page',
  archive_page: 'Archive page',
};

/** Most rows one edit_pages action changes, and rows a date trigger visits per day. */
export const MAX_EDIT_PAGES = 500;
export const MAX_ROWS_SCANNED = 5000;
export const MAX_DATE_ROWS = 200;
const MAX_EMAIL_RECIPIENTS = 20;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

// ---------------------------------------------------------------------------
// Write → events
// ---------------------------------------------------------------------------

/** True for automation-made writes. */
export const isAutomationActor = (actor: string | null | undefined) => !!actor && actor.startsWith('automation:');

/** Depth of the write that produced `page` (a person's edit is 0). */
export function depthOfWrite(page: Pick<Page, 'updatedBy' | 'automationDepth'>): number {
  return isAutomationActor(page.updatedBy) ? Math.max(1, Math.trunc(page.automationDepth ?? 1)) : 0;
}

/** Rows that automations watch: database rows that aren't templates or trashed. */
export function isAutomatableRow(page: Page | null | undefined): page is Page {
  return !!page && !!page.databaseId && !page.isTemplate && !page.deletedAt;
}

/** The events a page create / update produces (Firestore triggers). */
export function eventsForPageWrite(before: Page | null, after: Page | null): TriggerEvent[] {
  if (!isAutomatableRow(after)) return [];
  const base = { workspaceId: after.workspaceId, databaseId: after.databaseId!, page: after, actorId: after.updatedBy || after.createdBy || null, depth: depthOfWrite(after) };
  if (!before) {
    const events: TriggerEvent[] = [{ ...base, type: 'page_added', actorId: after.createdBy || base.actorId }];
    if (after.source?.kind === 'form') events.push({ ...base, type: 'form_submitted', actorId: after.createdBy || base.actorId, viewId: after.source.id ?? null });
    return events;
  }
  if (before.deletedAt || before.isTemplate) return [];
  if (before.title === after.title && JSON.stringify(before.properties ?? {}) === JSON.stringify(after.properties ?? {})) return [];
  return [{ ...base, type: 'property_edited', before }];
}

function valueOf(page: Page, database: Database, propertyId: string): unknown {
  const prop = database.properties[propertyId];
  if (!prop) return undefined;
  return getRowValue(toRowRecord(page), prop);
}

/** Rows before/after a write with formulas (and rollups) evaluated, from `conditionRowView`. */
export interface ComputedRowViews {
  before: RowRecord;
  after: RowRecord;
  schema: Schema;
}

/** Formula and rollup properties have no stored value: triggers on them compare computed views. */
const isComputedProp = (type: string | undefined) => type === 'formula' || type === 'rollup';

/**
 * Does `automation`'s trigger fire for `event`? (Conditions are checked separately.)
 * `views` (see dispatchEvent) lets "property edited" triggers watch formulas and rollups.
 */
export function triggerMatches(automation: Automation, event: TriggerEvent, database: Database, ctx: QueryContext, views?: ComputedRowViews | null): boolean {
  const trigger = automation.trigger;
  if (trigger.type !== event.type || automation.databaseId !== event.databaseId) return false;
  switch (trigger.type) {
    case 'property_edited': {
      if (!event.page || !event.before) return false;
      const prop = database.properties[trigger.propertyId];
      if (!prop) return false;
      if (isComputedProp(prop.type)) {
        if (!views) return false;
        const def = views.schema[trigger.propertyId] ?? prop;
        if (JSON.stringify(getRowValue(views.before, def) ?? null) === JSON.stringify(getRowValue(views.after, def) ?? null)) return false;
        if (!trigger.condition) return true;
        const group: FilterGroup = { kind: 'group', id: 'trigger', conjunction: 'and', children: [{ ...trigger.condition, propertyId: trigger.propertyId }] };
        return matchesFilter(views.after, group, views.schema, ctx);
      }
      const a = JSON.stringify(valueOf(event.before, database, trigger.propertyId) ?? null);
      const b = JSON.stringify(valueOf(event.page, database, trigger.propertyId) ?? null);
      if (a === b) return false;
      if (trigger.condition) {
        const group: FilterGroup = { kind: 'group', id: 'trigger', conjunction: 'and', children: [{ ...trigger.condition, propertyId: trigger.propertyId }] };
        return matchesFilter(toRowRecord(event.page), group, database.properties, ctx);
      }
      return true;
    }
    case 'form_submitted':
      return !trigger.viewId || trigger.viewId === event.viewId;
    case 'button_clicked':
      return !trigger.propertyId || trigger.propertyId === event.propertyId;
    default:
      return true;
  }
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

export interface RunOptions {
  /** Use this run id (idempotency marker for date triggers). */
  runId?: string;
  retryOf?: string | null;
  /** Log a 'skipped' run when conditions don't match (explicit triggers: buttons, webhooks, retries). */
  logConditionSkips?: boolean;
  /**
   * dispatchEvent only: run ids become `{dedupeKey}_{automationId}` and an existing run is
   * not repeated (Firestore triggers can deliver an event twice).
   */
  dedupeKey?: string;
}

interface Target {
  database: Database;
  container: Page;
}

interface RunState {
  deps: EngineDeps;
  workspaceId: string;
  database: Database | null;
  page: Page | null;
  owners: MemberInfo[];
  actorUid: string | null;
  notifyActorId: string | null;
  meta: WriteMeta;
  timezone: string;
  now: Date;
  names: Map<string, string>;
  payload: Record<string, unknown> | null;
  eventType: AutomationTrigger['type'] | 'button_block';
  label: { id: string | null; name: string };
  targets: Map<string, Target | null>;
}

/** Owners' access must hold for every one of them. */
const ownersCanEdit = (owners: MemberInfo[], page: Page) => owners.every((o) => canEdit(page, o.principals));
const ownersCanView = (owners: MemberInfo[], page: Page) => owners.every((o) => canView(page, o.principals));

/** uids whose access an automation runs with: its creator and its last (human) editor. */
export function automationOwnerUids(automation: Pick<Automation, 'createdBy' | 'updatedBy'>): string[] {
  const out = [automation.createdBy];
  if (automation.updatedBy && automation.updatedBy !== automation.createdBy && !isAutomationActor(automation.updatedBy) && automation.updatedBy !== 'system') out.push(automation.updatedBy);
  return out.filter(Boolean);
}

/** Active members for `uids`; throws AutomationError naming who lost access. */
export async function loadOwners(store: AutomationStore, workspaceId: string, uids: string[]): Promise<MemberInfo[]> {
  const members = await store.getMembers(workspaceId, uids);
  for (const uid of uids) {
    const m = members.find((x) => x.uid === uid);
    if (!m || m.status !== 'active') throw new AutomationError(`${m?.displayName || 'The person who set this up'} is no longer an active member of the workspace.`);
  }
  return members.filter((m) => uids.includes(m.uid));
}

async function loadTarget(state: RunState, databaseId: string): Promise<Target> {
  if (!state.targets.has(databaseId)) {
    const database = await state.deps.store.getDatabase(databaseId);
    const container = database && database.workspaceId === state.workspaceId ? await state.deps.store.getPage(database.containerPageId) : null;
    state.targets.set(databaseId, database && container ? { database, container } : null);
  }
  const target = state.targets.get(databaseId);
  if (!target || target.container.deletedAt) throw new AutomationError('The database this action writes to no longer exists.');
  if (target.container.archivedAt) throw new AutomationError(`“${target.database.title || 'Untitled'}” is archived.`);
  if (!ownersCanEdit(state.owners, target.container)) throw new AutomationError(`The automation’s owner can’t edit “${target.database.title || 'Untitled'}”.`);
  return target;
}

function requirePage(state: RunState): { page: Page; database: Database } {
  if (!state.page || !state.database) throw new AutomationError('This action needs a row, but the trigger doesn’t have one.');
  return { page: state.page, database: state.database };
}

function scopeFor(state: RunState, database: Database | null, page: Page | null): ValueScope {
  return {
    page,
    database,
    appUrl: state.deps.appUrl,
    timezone: state.timezone,
    now: state.now,
    actorName: state.actorUid ? state.names.get(state.actorUid) ?? null : null,
    userName: (uid) => state.names.get(uid) || 'Someone',
    payload: state.payload,
    actorUid: state.actorUid,
    triggerPage: state.page,
  };
}

function personUids(page: Page | null, propertyIds: string[] | undefined): string[] {
  if (!page || !propertyIds?.length) return [];
  return propertyIds.flatMap((id) => asStringArray(page.properties?.[id]));
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function executeAction(state: RunState, action: AutomationAction): Promise<void> {
  const { store, ports } = state.deps;
  switch (action.type) {
    case 'set_properties': {
      const { page, database } = requirePage(state);
      if (!ownersCanEdit(state.owners, page)) throw new AutomationError('The automation’s owner can’t edit this row.');
      const patch = resolveValues(database, action.values, page, scopeFor(state, database, page));
      if (patch.title === undefined && !Object.keys(patch.properties).length) return;
      await store.updatePage(page, patch, state.meta);
      state.page = { ...page, title: patch.title ?? page.title, properties: { ...page.properties, ...patch.properties } };
      return;
    }

    case 'add_page': {
      const target = await loadTarget(state, action.databaseId);
      const scope = scopeFor(state, state.database, state.page);
      const fromPayload = state.eventType === 'webhook' ? valuesFromPayload(target.database, state.payload) : { properties: {} };
      const resolved = resolveValues(target.database, action.values, null, scope);
      const title = resolved.title ?? (action.title ? renderTemplate(action.title, scope).trim().slice(0, 2000) : undefined) ?? fromPayload.title ?? '';
      await store.createRow(
        {
          database: target.database,
          container: target.container,
          title,
          properties: { ...fromPayload.properties, ...resolved.properties },
          templateId: action.templateId || null,
          source: { kind: 'automation', id: state.label.id },
        },
        state.meta
      );
      return;
    }

    case 'edit_pages': {
      const target = await loadTarget(state, action.databaseId);
      const ctx = makeContext({ currentUserId: state.actorUid || '', now: state.now, timezone: state.timezone });
      // Formulas filter on their server-cached values (computed.formulas).
      const targetSchema = formulaQuerySchema(target.database.properties);
      const rows = (await store.listRows(target.database.id, MAX_ROWS_SCANNED)).filter(
        (row) =>
          !row.archivedAt &&
          matchesFilter(cachedFormulaRow(rowRecordOfPage(row), target.database.properties, targetSchema), action.filter, targetSchema, ctx) &&
          ownersCanEdit(state.owners, row)
      );
      for (const row of rows.slice(0, MAX_EDIT_PAGES)) {
        const fresh = state.page && row.id === state.page.id ? state.page : row;
        const patch = resolveValues(target.database, action.values, fresh, scopeFor(state, state.database, state.page));
        if (patch.title === undefined && !Object.keys(patch.properties).length) continue;
        await store.updatePage(fresh, patch, state.meta);
        if (state.page && row.id === state.page.id) state.page = { ...fresh, title: patch.title ?? fresh.title, properties: { ...fresh.properties, ...patch.properties } };
      }
      return;
    }

    case 'notify': {
      const recipients = [...new Set([...(action.userIds || []), ...personUids(state.page, action.includePersonPropertyIds)])];
      if (!recipients.length) return;
      await store.notify({
        workspaceId: state.workspaceId,
        recipientIds: recipients,
        type: 'automation',
        actorId: state.notifyActorId,
        page: state.page,
        payload: { text: renderTemplate(action.message || '', scopeFor(state, state.database, state.page)).slice(0, 1000), automationName: state.label.name },
      });
      return;
    }

    case 'send_email': {
      const literal = (action.to || []).map((s) => s.trim().toLowerCase()).filter((s) => EMAIL_RE.test(s));
      const uids = personUids(state.page, action.includePersonPropertyIds);
      const people = uids.length ? (await store.getMembers(state.workspaceId, uids)).filter((m) => m.status === 'active' && m.email) : [];
      const to = [...new Set([...literal, ...people.map((m) => m.email.toLowerCase())])].slice(0, MAX_EMAIL_RECIPIENTS);
      if (!to.length) throw new AutomationError('This email has no valid recipients.');
      const scope = scopeFor(state, state.database, state.page);
      const subject = renderTemplate(action.subject || '', scope).replace(/[\r\n]+/g, ' ').slice(0, 200) || 'Update from Mustard Workspace';
      const body = renderTemplate(action.body || '', scope);
      const link = state.page ? pageUrl(state.deps.appUrl, state.page) : null;
      await ports.email.sendEmail({
        to,
        subject,
        text: `${body}${link ? `\n\nOpen: ${link}` : ''}\n\n— Sent by an automation in Mustard Workspace`,
        html: `<p>${escapeHtml(body).replace(/\n/g, '<br>')}</p>${link ? `<p><a href="${escapeHtml(link)}">Open in Mustard Workspace</a></p>` : ''}<p style="color:#6b7283;font-size:12px">Sent by an automation in Mustard Workspace.</p>`,
      });
      return;
    }

    case 'google_chat': {
      const text = renderTemplate(action.message || '', scopeFor(state, state.database, state.page)).slice(0, 4000);
      if (!text.trim()) throw new AutomationError('The Google Chat message is empty.');
      await ports.chat.sendChatMessage({ workspaceId: state.workspaceId, webhookId: action.webhookId, text });
      return;
    }

    case 'google_calendar_event': {
      const { page, database } = requirePage(state);
      const prop = database.properties[action.datePropertyId];
      if (!prop || prop.type !== 'date') throw new AutomationError('Choose a date property for the calendar event.');
      const date = page.properties?.[prop.id] as DateValue | null | undefined;
      const start = asDateStart(date);
      if (!start) throw new AutomationError(`“${prop.name}” is empty on this row, so there is no time for the event.`);
      const attendeeUids = personUids(page, action.attendeePropertyIds);
      const attendees = attendeeUids.length ? (await store.getMembers(state.workspaceId, attendeeUids)).filter((m) => m.status === 'active' && m.email).map((m) => m.email) : [];
      const scope = scopeFor(state, database, page);
      await ports.calendar.upsertEvent({
        workspaceId: state.workspaceId,
        ownerUid: state.owners[0].uid,
        calendarId: action.calendarId,
        page,
        title: renderTemplate(action.titleTemplate || '{{title}}', scope).slice(0, 500) || page.title || 'Untitled',
        start,
        end: date?.end ?? null,
        allDay: !hasTime(start),
        attendeeEmails: attendees,
        addMeet: !!action.addMeet,
        description: pageUrl(state.deps.appUrl, page),
      });
      return;
    }

    case 'webhook': {
      const database = state.database;
      const page = state.page;
      let properties: Record<string, string> | undefined;
      if (action.includeProperties && page && database) {
        const row = toRowRecord(page);
        properties = {};
        for (const id of database.propertyOrder) {
          const prop = database.properties[id];
          if (!prop || prop.type === 'button') continue;
          properties[prop.name] = valueToText(getRowValue(row, prop), prop, { userName: (u) => state.names.get(u) || u }).slice(0, 2000);
        }
      }
      const body = {
        automation: { id: state.label.id, name: state.label.name },
        event: state.eventType,
        firedAt: state.now.toISOString(),
        database: database ? { id: database.id, title: database.title } : null,
        page: page ? { id: page.id, title: page.title, url: pageUrl(state.deps.appUrl, page), ...(properties ? { properties } : {}) } : null,
      };
      const res = await ports.webhook.post(action.url, body);
      if (res.status >= 400) throw new AutomationError(`The webhook answered with HTTP ${res.status}.`);
      return;
    }

    case 'ai_autofill': {
      const { page } = requirePage(state);
      if (!ownersCanEdit(state.owners, page)) throw new AutomationError('The automation’s owner can’t edit this row.');
      await ports.ai.autofill({ workspaceId: state.workspaceId, page, propertyIds: action.propertyIds });
      return;
    }

    case 'duplicate_page': {
      const { page, database } = requirePage(state);
      const target = await loadTarget(state, database.id);
      if (!ownersCanView(state.owners, page)) throw new AutomationError('The automation’s owner can’t open this row.');
      await store.duplicateRow(page, target.database, target.container, state.meta);
      return;
    }

    case 'archive_page': {
      const { page } = requirePage(state);
      if (!ownersCanEdit(state.owners, page)) throw new AutomationError('The automation’s owner can’t edit this row.');
      if (page.archivedAt) return;
      await store.updatePage(page, { archivedAt: state.meta.now }, state.meta);
      state.page = { ...page, archivedAt: state.meta.now };
      return;
    }

    default: {
      const unknown: never = action;
      throw new AutomationError(`Unknown action ${(unknown as { type?: string }).type ?? ''}.`);
    }
  }
}

function describeError(err: unknown): string {
  if (err instanceof AutomationError) return err.message;
  if (err instanceof Error && err.message) return err.message.slice(0, 500);
  return 'Something went wrong.';
}

export interface ExecuteInput {
  workspaceId: string;
  database: Database | null;
  page: Page | null;
  actions: AutomationAction[];
  owners: MemberInfo[];
  actorUid: string | null;
  notifyActorId: string | null;
  meta: WriteMeta;
  timezone: string;
  payload?: Record<string, unknown> | null;
  eventType: AutomationTrigger['type'] | 'button_block';
  label: { id: string | null; name: string };
}

/** Run actions in order; stops at the first failure and throws AutomationError("Step n …"). */
export async function executeActions(deps: EngineDeps, input: ExecuteInput): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const nameUids = new Set<string>(input.actorUid ? [input.actorUid] : []);
  if (input.page && input.database) {
    for (const prop of Object.values(input.database.properties)) {
      if (prop.type === 'person') asStringArray(input.page.properties?.[prop.id]).forEach((u) => nameUids.add(u));
    }
  }
  const members = nameUids.size ? await deps.store.getMembers(input.workspaceId, [...nameUids].slice(0, 100)) : [];
  const state: RunState = {
    deps,
    workspaceId: input.workspaceId,
    database: input.database,
    page: input.page,
    owners: input.owners,
    // Only workspace members count as "the person who triggered it" (public form submitters don't).
    actorUid: input.actorUid && members.some((m) => m.uid === input.actorUid) ? input.actorUid : null,
    notifyActorId: input.notifyActorId,
    meta: input.meta,
    timezone: safeTimeZone(input.timezone),
    now,
    names: new Map(members.map((m) => [m.uid, m.displayName || m.email || 'Someone'])),
    payload: input.payload ?? null,
    eventType: input.eventType,
    label: input.label,
    targets: new Map(),
  };
  if (!input.owners.length) throw new AutomationError('Nobody owns this automation any more.');
  for (let i = 0; i < input.actions.length; i++) {
    const action = input.actions[i];
    try {
      await executeAction(state, action);
    } catch (err) {
      const prefix = input.actions.length > 1 ? `Step ${i + 1} (${ACTION_LABEL[action.type] || action.type}): ` : `${ACTION_LABEL[action.type] || action.type}: `;
      throw new AutomationError(prefix + describeError(err));
    }
  }
}

/**
 * Run one automation for one event: loop guard, access checks, conditions, actions, then the
 * run log and the automation's counters. Never throws for automation failures; the returned
 * run carries the status. Returns null when conditions don't match and skips aren't logged.
 */
export async function runAutomation(deps: EngineDeps, automation: Automation, event: TriggerEvent, opts: RunOptions = {}): Promise<AutomationRunRecord | null> {
  const { store } = deps;
  const startedAt = (deps.now?.() ?? new Date()).toISOString();
  const run: AutomationRunRecord = {
    id: opts.runId || (deps.newId ?? newId)(),
    workspaceId: automation.workspaceId,
    automationId: automation.id,
    databaseId: automation.databaseId,
    containerPageId: automation.containerPageId,
    pageId: event.page?.id ?? null,
    status: 'success',
    error: null,
    triggerType: event.type,
    actorId: event.actorId,
    depth: event.depth,
    startedAt,
    finishedAt: null,
    retryOf: opts.retryOf ?? null,
    payload: event.payload ? capPayload(event.payload) : null,
    propertyId: event.propertyId ?? null,
  };
  const finish = async (status: AutomationRunRecord['status'], error: string | null) => {
    run.status = status;
    run.error = error;
    run.finishedAt = (deps.now?.() ?? new Date()).toISOString();
    await store.saveRun(run);
    if (status !== 'skipped') await store.recordResult(automation.id, { at: run.finishedAt, error });
    return run;
  };

  // Loop guard (§8.2): a write already `MAX_AUTOMATION_DEPTH` automation steps deep starts nothing.
  if (event.depth >= MAX_AUTOMATION_DEPTH) {
    return finish('skipped', `Stopped by the loop guard: this change came from ${event.depth} automation steps in a row (limit ${MAX_AUTOMATION_DEPTH}). Check for automations that trigger each other.`);
  }

  try {
    if (event.workspaceId !== automation.workspaceId || event.databaseId !== automation.databaseId) throw new AutomationError('This event belongs to a different database.');
    const database = await store.getDatabase(automation.databaseId);
    const container = database ? await store.getPage(database.containerPageId) : null;
    if (!database || !container || container.deletedAt) throw new AutomationError('The database for this automation no longer exists.');
    const owners = await loadOwners(store, automation.workspaceId, automationOwnerUids(automation));
    if (!ownersCanEdit(owners, container)) throw new AutomationError('The automation’s owner can no longer edit this database.');

    let page = event.page;
    if (page) {
      if (page.databaseId !== automation.databaseId || page.workspaceId !== automation.workspaceId) throw new AutomationError('That row isn’t in this database.');
      if (page.deletedAt) return finish('skipped', 'The row is in the trash.');
      page = { ...page };
    } else if (!PAGELESS_TRIGGERS.includes(automation.trigger.type) && automation.actions.some((a) => PAGE_ACTIONS.includes(a.type))) {
      throw new AutomationError('This trigger needs a row.');
    }

    const timezone = await store.getWorkspaceTimezone(automation.workspaceId);
    const actorUid = event.actorId && !isAutomationActor(event.actorId) ? event.actorId : null;
    if (page && automation.conditions) {
      const ctx = makeContext({ currentUserId: actorUid || '', now: deps.now?.() ?? new Date(), timezone });
      // Formulas (and rollups) in conditions are evaluated fresh for this row.
      const view = await conditionRowView(store, database, page, { timezone, now: ctx.now, filter: automation.conditions });
      if (!matchesFilter(view.row, automation.conditions, view.schema, ctx)) {
        if (!opts.logConditionSkips) return null;
        return finish('skipped', 'The row didn’t match the automation’s conditions.');
      }
    }

    await executeActions(deps, {
      workspaceId: automation.workspaceId,
      database,
      page,
      actions: automation.actions,
      owners,
      actorUid,
      notifyActorId: automationActor(automation.id),
      meta: { actor: automationActor(automation.id), depth: event.depth + 1, now: run.startedAt },
      timezone,
      payload: event.payload ?? null,
      eventType: event.type,
      label: { id: automation.id, name: automation.name },
    });
    return finish('success', null);
  } catch (err) {
    return finish('failed', describeError(err));
  }
}

/** Run every enabled automation whose trigger matches `event`. */
export async function dispatchEvent(deps: EngineDeps, automations: Automation[], event: TriggerEvent, opts: RunOptions = {}): Promise<AutomationRunRecord[]> {
  const candidates = automations.filter((a) => a.enabled && a.databaseId === event.databaseId && a.trigger.type === event.type);
  if (!candidates.length) return [];
  const database = await deps.store.getDatabase(event.databaseId);
  if (!database) return [];
  const timezone = await deps.store.getWorkspaceTimezone(event.workspaceId);
  const ctx = makeContext({ currentUserId: event.actorId && !isAutomationActor(event.actorId) ? event.actorId : '', now: deps.now?.() ?? new Date(), timezone });
  // "Property edited" on a formula/rollup: compare the computed values before and after.
  const watched = candidates
    .map((a) => (a.trigger.type === 'property_edited' ? a.trigger.propertyId : null))
    .filter((id): id is string => !!id && isComputedProp(database.properties[id]?.type));
  let views: ComputedRowViews | null = null;
  if (watched.length && event.page && event.before) {
    const opts2 = { timezone, now: ctx.now, propertyIds: watched };
    const [before, after] = await Promise.all([conditionRowView(deps.store, database, event.before, opts2), conditionRowView(deps.store, database, event.page, opts2)]);
    views = { before: before.row, after: after.row, schema: after.schema };
  }
  const runs: AutomationRunRecord[] = [];
  for (const automation of candidates) {
    if (!triggerMatches(automation, event, database, ctx, views)) continue;
    let runOpts = opts;
    if (opts.dedupeKey) {
      const runId = `${opts.dedupeKey}_${automation.id}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(-128);
      if (await deps.store.runExists(runId)) continue;
      runOpts = { ...opts, runId, dedupeKey: undefined };
    }
    const run = await runAutomation(deps, automation, event, runOpts);
    if (run) runs.push(run);
  }
  return runs;
}

const MAX_PAYLOAD_CHARS = 10_000;

function capPayload(payload: Record<string, unknown>): Record<string, unknown> | null {
  try {
    const json = JSON.stringify(payload);
    if (json.length <= MAX_PAYLOAD_CHARS) return JSON.parse(json) as Record<string, unknown>;
    return { _truncated: true };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Scheduling (scheduled + date_arrives)
// ---------------------------------------------------------------------------

/** When a scheduled / date automation should next be looked at (null = never). */
export function computeNextRunAt(automation: Pick<Automation, 'enabled' | 'trigger'>, workspaceTimezone: string | null | undefined, after: Date): string | null {
  if (!automation.enabled) return null;
  const trigger = automation.trigger;
  try {
    if (trigger.type === 'scheduled') return nextCronRun(trigger.cron, trigger.timezone || DEFAULT_TIMEZONE, after)?.toISOString() ?? null;
    if (trigger.type === 'date_arrives') return nextDailyRun(trigger.time, workspaceTimezone || DEFAULT_TIMEZONE, after).toISOString();
  } catch {
    return null;
  }
  return null;
}

/** Calendar day a date_arrives trigger looks for today: the date property must equal it. */
export function dateArrivesTargetDay(trigger: Extract<AutomationTrigger, { type: 'date_arrives' }>, timezone: string, now: Date): { today: string; target: string } {
  const today = dayOfInstant(now.getTime(), safeTimeZone(timezone));
  // offsetDays: -1 = one day before the date, 2 = two days after it.
  return { today, target: dayFromIndex(dayIndex(today) - Math.trunc(trigger.offsetDays || 0)) };
}

/**
 * Run a due scheduled / date automation (the caller has claimed it, see the scheduler).
 * date_arrives runs once per row per day: the run id is the idempotency marker.
 */
export async function runDueAutomation(deps: EngineDeps, automation: Automation): Promise<AutomationRunRecord[]> {
  const now = deps.now?.() ?? new Date();
  const trigger = automation.trigger;
  if (trigger.type === 'scheduled') {
    const run = await runAutomation(deps, automation, { type: 'scheduled', workspaceId: automation.workspaceId, databaseId: automation.databaseId, page: null, actorId: null, depth: 0 });
    return run ? [run] : [];
  }
  if (trigger.type !== 'date_arrives') return [];
  const database = await deps.store.getDatabase(automation.databaseId);
  if (!database) return [];
  const prop = database.properties[trigger.propertyId];
  const timezone = await deps.store.getWorkspaceTimezone(automation.workspaceId);
  const { today, target } = dateArrivesTargetDay(trigger, timezone, now);
  if (!prop) return [];
  const rows = (await deps.store.listRows(database.id, MAX_ROWS_SCANNED)).filter((row) => {
    if (row.archivedAt) return false;
    const start = asDateStart(getRowValue(toRowRecord(row), prop));
    return !!start && calendarDay(start, safeTimeZone(timezone)) === target;
  });
  const runs: AutomationRunRecord[] = [];
  for (const row of rows.slice(0, MAX_DATE_ROWS)) {
    const runId = `da_${automation.id}_${row.id}_${today}`;
    if (await deps.store.runExists(runId)) continue;
    const run = await runAutomation(
      deps,
      automation,
      { type: 'date_arrives', workspaceId: automation.workspaceId, databaseId: automation.databaseId, page: row, actorId: null, depth: 0 },
      { runId, logConditionSkips: true }
    );
    if (run) runs.push(run);
  }
  return runs;
}

// ---------------------------------------------------------------------------
// Buttons (§8.2: "Buttons reuse the same action engine")
// ---------------------------------------------------------------------------

export interface ButtonResult {
  ok: boolean;
  error: string | null;
  /** button_clicked automations that ran. */
  runs: AutomationRunRecord[];
}

/**
 * A click on a button property: run its actions as the person who clicked (their access is
 * what's checked), then any enabled button_clicked automations for that property.
 */
export async function runButtonProperty(
  deps: EngineDeps,
  input: {
    database: Database;
    page: Page;
    propertyId: string;
    clicker: MemberInfo;
    automations: Automation[];
  }
): Promise<ButtonResult> {
  const prop = input.database.properties[input.propertyId];
  if (!prop || prop.type !== 'button') return { ok: false, error: 'That button no longer exists.', runs: [] };
  if (input.page.databaseId !== input.database.id || input.page.deletedAt) return { ok: false, error: 'That row isn’t in this database.', runs: [] };
  if (!canEdit(input.page, input.clicker.principals)) return { ok: false, error: 'You need edit access to this row to use its buttons.', runs: [] };
  const now = (deps.now?.() ?? new Date()).toISOString();
  let error: string | null = null;
  if (prop.actions?.length) {
    try {
      await executeActions(deps, {
        workspaceId: input.database.workspaceId,
        database: input.database,
        page: input.page,
        actions: prop.actions,
        owners: [input.clicker],
        actorUid: input.clicker.uid,
        notifyActorId: input.clicker.uid,
        meta: { actor: input.clicker.uid, depth: 0, now },
        timezone: await deps.store.getWorkspaceTimezone(input.database.workspaceId),
        eventType: 'button_clicked',
        label: { id: null, name: prop.label || prop.name },
      });
    } catch (err) {
      error = describeError(err);
    }
  }
  const runs = await dispatchEvent(
    deps,
    input.automations,
    { type: 'button_clicked', workspaceId: input.database.workspaceId, databaseId: input.database.id, page: input.page, actorId: input.clicker.uid, depth: 0, propertyId: input.propertyId },
    { logConditionSkips: true }
  );
  const failed = runs.find((r) => r.status === 'failed');
  if (!error && failed) error = failed.error;
  return { ok: !error, error, runs };
}

/** A button block in a page (not tied to a row): BLOCK_ACTIONS only, run as the clicker. */
export async function runButtonBlock(deps: EngineDeps, input: { hostPage: Page; actions: AutomationAction[]; clicker: MemberInfo; label?: string }): Promise<{ ok: boolean; error: string | null }> {
  const bad = input.actions.find((a) => !BLOCK_ACTIONS.includes(a.type));
  if (bad) return { ok: false, error: `${ACTION_LABEL[bad.type]} can’t be used in a button block.` };
  if (!canEdit(input.hostPage, input.clicker.principals)) return { ok: false, error: 'You need edit access to this page to use its buttons.' };
  try {
    await executeActions(deps, {
      workspaceId: input.hostPage.workspaceId,
      database: null,
      page: input.hostPage,
      actions: input.actions,
      owners: [input.clicker],
      actorUid: input.clicker.uid,
      notifyActorId: input.clicker.uid,
      meta: { actor: input.clicker.uid, depth: 0, now: (deps.now?.() ?? new Date()).toISOString() },
      timezone: await deps.store.getWorkspaceTimezone(input.hostPage.workspaceId),
      eventType: 'button_block',
      label: { id: null, name: input.label || 'Button' },
    });
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: describeError(err) };
  }
}
