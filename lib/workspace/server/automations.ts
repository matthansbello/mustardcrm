import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  BLOCK_ACTIONS,
  PAGELESS_TRIGGERS,
  PAGE_ACTIONS,
  computeNextRunAt,
  createFirestoreAutomationStore,
  dispatchEvent,
  isWritableProperty,
  runAutomation,
  runButtonBlock,
  runButtonProperty,
  toRowRecord,
  validateCron,
  valueKindsFor,
  type AutomationRunRecord,
  type EngineDeps,
  type MemberInfo,
} from '@/lib/workspace/core/automations';
import { coreEnvFromProcess } from '@/lib/workspace/core/records';
import type { z } from 'zod';
import type { automationActionRequestSchema, automationCreateSchema, automationPreviewSchema, automationRunButtonSchema } from '@/lib/workspace/shared/automationSchemas';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '@/lib/workspace/shared/config';
import { newId, secretToken } from '@/lib/workspace/shared/ids';
import { canEdit, canView } from '@/lib/workspace/shared/permissions';
import { makeContext } from '@/lib/workspace/shared/query/context';
import { safeTimeZone } from '@/lib/workspace/shared/query/dates';
import { filterRows, validateFilter } from '@/lib/workspace/shared/query/filter';
import type { ActionValue, Automation, AutomationAction, AutomationTrigger, Database, FilterGroup, Page, Workspace } from '@/lib/workspace/shared/types';
import { webhookUrlProblem } from './ports/webhook';
import { serverIntegrationPorts } from './ports';
import { HttpError, loadAdmin, nowIso, type Admin, type WsContext } from './context';
import { assertCanEdit, assertCanView, loadPage } from './pages';

/**
 * Automations API (notionprd.md §8.2). Reads happen client-side through Firestore
 * (rules: readable with the database's container page); every write goes through here.
 * Execution uses the shared engine (lib/workspace/core/automations).
 */

type CreateInput = z.output<typeof automationCreateSchema>;
type ActionRequest = z.output<typeof automationActionRequestSchema>;
type PreviewInput = z.output<typeof automationPreviewSchema>;
type RunButtonInput = z.output<typeof automationRunButtonSchema>;

const automationsCol = (db: Firestore) => db.collection(COLLECTIONS.automations);
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
/** Automations per database (keeps trigger fan-out bounded). */
const MAX_AUTOMATIONS_PER_DATABASE = 50;

function appUrl(origin?: string): string {
  return (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || origin || '').replace(/\/$/, '');
}

export function engineDeps(admin: Pick<Admin, 'adminDb' | 'adminStorage'>, workspaceId: string, origin?: string): EngineDeps {
  const env = coreEnvFromProcess(admin.adminDb);
  return {
    store: createFirestoreAutomationStore(env, { bucket: admin.adminStorage.bucket() }),
    ports: serverIntegrationPorts(env, workspaceId),
    appUrl: appUrl(origin) || undefined,
  };
}

function callerAsMember(ctx: WsContext): MemberInfo {
  if (!ctx.member) throw new HttpError(403, 'You are not a member of this workspace.', 'not_member');
  return {
    uid: ctx.uid,
    email: ctx.member.email || ctx.email,
    displayName: ctx.member.displayName || ctx.name || ctx.email,
    role: ctx.member.role,
    status: ctx.member.status,
    principals: ctx.principals,
  };
}

export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** Constant-time check of a webhook secret against the stored SHA-256 hex hash. */
export function webhookSecretMatches(provided: string | null | undefined, storedHash: string | null | undefined): boolean {
  const a = Buffer.from(hashSecret(provided || ''), 'hex');
  // A missing hash still costs one comparison, so timing doesn't say whether it exists.
  const b = Buffer.from(storedHash && /^[0-9a-f]{64}$/.test(storedHash) ? storedHash : hashSecret(`missing:${provided || ''}:x`), 'hex');
  return timingSafeEqual(a, b) && !!provided && !!storedHash;
}

const webhookUrl = (origin: string | undefined, automationId: string, secret: string) =>
  `${appUrl(origin)}/api/hooks/automations/${encodeURIComponent(automationId)}?secret=${encodeURIComponent(secret)}`;

async function workspaceTimezone(db: Firestore, workspaceId: string): Promise<string> {
  const snap = await db.collection(COLLECTIONS.workspaces).doc(workspaceId).get();
  return (snap.data() as Workspace | undefined)?.settings?.timezone || DEFAULT_TIMEZONE;
}

// ---------------------------------------------------------------------------
// Loading + access
// ---------------------------------------------------------------------------

async function loadDatabase(ctx: WsContext, databaseId: string): Promise<{ database: Database; container: Page }> {
  const snap = await ctx.db.collection(COLLECTIONS.databases).doc(databaseId).get();
  const database = snap.exists ? ({ ...(snap.data() as Database), id: snap.id } as Database) : null;
  if (!database || database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  const container = await loadPage(ctx, database.containerPageId);
  return { database, container };
}

/** Caller must be able to edit the database (its container page) to manage its automations. */
async function loadEditableDatabase(ctx: WsContext, databaseId: string) {
  const loaded = await loadDatabase(ctx, databaseId);
  assertCanEdit(ctx, loaded.container);
  if (loaded.container.deletedAt) throw new HttpError(409, 'That database is in the trash.', 'trashed');
  return loaded;
}

async function loadAutomation(ctx: WsContext, automationId: string): Promise<Automation> {
  const snap = await automationsCol(ctx.db).doc(automationId).get();
  const automation = snap.exists ? ({ ...(snap.data() as Automation), id: snap.id } as Automation) : null;
  if (!automation || automation.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Automation not found.', 'not_found');
  return automation;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const bad = (message: string) => new HttpError(400, message, 'bad_request');

function checkValues(database: Database, values: Record<string, ActionValue> | undefined, where: string) {
  for (const [propertyId, value] of Object.entries(values || {})) {
    const prop = database.properties[propertyId];
    if (!prop) throw bad(`${where}: a property it sets no longer exists.`);
    if (!isWritableProperty(prop)) throw bad(`${where}: “${prop.name}” can’t be set by an automation.`);
    if (!valueKindsFor(prop).includes(value.kind)) throw bad(`${where}: “${prop.name}” can’t be set that way.`);
  }
}

function checkFilter(filter: FilterGroup | null | undefined, database: Database, where: string) {
  if (!filter) return;
  const errors = validateFilter(filter, database.properties);
  if (errors.length) throw bad(`${where}: ${errors[0]}`);
}

/**
 * Reject automations that can't work, and — because they run with server privileges —
 * any action that writes to a database the caller can't edit.
 */
async function validateAutomation(ctx: WsContext, database: Database, trigger: AutomationTrigger, conditions: FilterGroup | null, actions: AutomationAction[]) {
  switch (trigger.type) {
    case 'property_edited': {
      const prop = database.properties[trigger.propertyId];
      if (!prop) throw bad('Choose the property to watch.');
      if (prop.type === 'button') throw bad('Use the “Button clicked” trigger for buttons.');
      break;
    }
    case 'date_arrives': {
      const prop = database.properties[trigger.propertyId];
      if (!prop || !['date', 'created_time', 'last_edited_time'].includes(prop.type)) throw bad('Choose a date property.');
      break;
    }
    case 'scheduled': {
      const problem = validateCron(trigger.cron);
      if (problem) throw bad(problem);
      if (safeTimeZone(trigger.timezone) !== trigger.timezone) throw bad('Choose a valid time zone.');
      break;
    }
    case 'button_clicked':
      if (trigger.propertyId && database.properties[trigger.propertyId]?.type !== 'button') throw bad('Choose a button property.');
      break;
    default:
      break;
  }

  const pageless = PAGELESS_TRIGGERS.includes(trigger.type);
  if (pageless && conditions?.children.length) throw bad('Conditions need a row, and this trigger doesn’t have one.');
  checkFilter(conditions, database, 'Conditions');

  const targets = new Map<string, Database>();
  const target = async (databaseId: string, where: string): Promise<Database> => {
    if (!targets.has(databaseId)) {
      const loaded = databaseId === database.id ? { database, container: await loadPage(ctx, database.containerPageId) } : await loadDatabase(ctx, databaseId).catch(() => null);
      if (!loaded || !canView(loaded.container, ctx.principals)) throw bad(`${where}: that database doesn’t exist or you can’t open it.`);
      if (!canEdit(loaded.container, ctx.principals)) throw bad(`${where}: you can’t edit “${loaded.database.title || 'Untitled'}”, so an automation can’t either.`);
      targets.set(databaseId, loaded.database);
    }
    return targets.get(databaseId)!;
  };

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    const where = `Action ${i + 1}`;
    if (pageless && PAGE_ACTIONS.includes(action.type)) throw bad(`${where} needs a row, but this trigger doesn’t have one.`);
    switch (action.type) {
      case 'set_properties':
        checkValues(database, action.values, where);
        break;
      case 'add_page': {
        const t = await target(action.databaseId, where);
        checkValues(t, action.values, where);
        if (action.templateId) {
          const tpl = await ctx.db.collection(COLLECTIONS.pages).doc(action.templateId).get();
          if (!tpl.exists || tpl.get('databaseId') !== t.id || !tpl.get('isTemplate')) throw bad(`${where}: that template no longer exists.`);
        }
        break;
      }
      case 'edit_pages': {
        const t = await target(action.databaseId, where);
        checkValues(t, action.values, where);
        checkFilter(action.filter, t, where);
        if (!Object.keys(action.values).length) throw bad(`${where}: choose at least one property to change.`);
        break;
      }
      case 'notify':
        if (!action.message.trim()) throw bad(`${where}: write the notification message.`);
        if (!action.userIds.length && !action.includePersonPropertyIds?.length) throw bad(`${where}: choose who to notify.`);
        break;
      case 'send_email':
        if (action.to.some((e) => !EMAIL_RE.test(e.trim()))) throw bad(`${where}: “${action.to.find((e) => !EMAIL_RE.test(e.trim()))}” isn’t an email address.`);
        if (!action.to.length && !action.includePersonPropertyIds?.length) throw bad(`${where}: add at least one recipient.`);
        if (!action.subject.trim()) throw bad(`${where}: add a subject.`);
        break;
      case 'google_chat': {
        const hook = await ctx.db.collection(COLLECTIONS.chatWebhooks).doc(action.webhookId).get();
        if (!hook.exists || hook.get('workspaceId') !== ctx.workspaceId) throw bad(`${where}: choose a Google Chat space.`);
        if (!action.message.trim()) throw bad(`${where}: write the message.`);
        break;
      }
      case 'google_calendar_event': {
        if (database.properties[action.datePropertyId]?.type !== 'date') throw bad(`${where}: choose a date property.`);
        break;
      }
      case 'webhook': {
        const problem = webhookUrlProblem(action.url);
        if (problem) throw bad(`${where}: ${problem}`);
        break;
      }
      case 'ai_autofill':
      case 'duplicate_page':
      case 'archive_page':
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Create / update / delete
// ---------------------------------------------------------------------------

export interface AutomationWriteResult {
  automation: Automation;
  /** Only when a webhook secret was just created: shown once, never stored. */
  webhookUrl?: string;
}

/** Strip server-only fields before returning to the client. */
function publicAutomation(a: Automation): Automation {
  return { ...a, webhookSecretHash: a.webhookSecretHash ? 'set' : null };
}

export async function createAutomation(ctx: WsContext, input: CreateInput, origin?: string): Promise<AutomationWriteResult> {
  const { database, container } = await loadEditableDatabase(ctx, input.databaseId);
  await validateAutomation(ctx, database, input.trigger, input.conditions, input.actions);
  const existing = await automationsCol(ctx.db).where('databaseId', '==', database.id).select('workspaceId').get();
  if (existing.size >= MAX_AUTOMATIONS_PER_DATABASE) throw bad(`A database can have up to ${MAX_AUTOMATIONS_PER_DATABASE} automations.`);

  const now = nowIso();
  const id = newId();
  let secret: string | null = null;
  if (input.trigger.type === 'webhook') secret = secretToken();
  const automation: Automation = {
    id,
    workspaceId: ctx.workspaceId,
    databaseId: database.id,
    containerPageId: container.id,
    name: input.name || defaultName(input.trigger),
    enabled: input.enabled,
    trigger: input.trigger,
    conditions: input.conditions?.children.length ? input.conditions : null,
    actions: input.actions,
    runCount: 0,
    lastRunAt: null,
    lastError: null,
    webhookSecretHash: secret ? hashSecret(secret) : null,
    nextRunAt: computeNextRunAt({ enabled: input.enabled, trigger: input.trigger }, await workspaceTimezone(ctx.db, ctx.workspaceId), new Date()),
    createdAt: now,
    createdBy: ctx.uid,
    updatedAt: now,
    updatedBy: ctx.uid,
  };
  await automationsCol(ctx.db).doc(id).set(JSON.parse(JSON.stringify(automation)));
  return { automation: publicAutomation(automation), ...(secret ? { webhookUrl: webhookUrl(origin, id, secret) } : {}) };
}

function defaultName(trigger: AutomationTrigger): string {
  const label: Record<AutomationTrigger['type'], string> = {
    page_added: 'When a page is added',
    property_edited: 'When a property is edited',
    date_arrives: 'When a date arrives',
    scheduled: 'On a schedule',
    form_submitted: 'When a form is submitted',
    button_clicked: 'When a button is clicked',
    webhook: 'When a webhook is received',
  };
  return label[trigger.type];
}

export async function automationAction(ctx: WsContext, automationId: string, input: ActionRequest, origin?: string): Promise<{ ok: true; automation?: Automation; webhookUrl?: string }> {
  const automation = await loadAutomation(ctx, automationId);
  const { database } = await loadEditableDatabase(ctx, automation.databaseId);
  const ref = automationsCol(ctx.db).doc(automation.id);
  const now = nowIso();

  if (input.action === 'delete') {
    await ref.delete();
    return { ok: true };
  }

  // Turning an automation off is always allowed (no access re-validation): it only stops runs.
  if (input.action === 'setEnabled' && !input.enabled) {
    await ref.update({ enabled: false, nextRunAt: null, updatedAt: now, updatedBy: ctx.uid });
    return { ok: true, automation: publicAutomation({ ...automation, enabled: false, nextRunAt: null, updatedAt: now, updatedBy: ctx.uid }) };
  }

  const next: Automation = { ...automation };
  let secret: string | null = null;
  if (input.action === 'setEnabled') next.enabled = input.enabled;
  if (input.action === 'rotateSecret') {
    if (automation.trigger.type !== 'webhook') throw bad('Only webhook automations have a secret URL.');
    secret = secretToken();
    next.webhookSecretHash = hashSecret(secret);
  }
  if (input.action === 'update') {
    if (input.name !== undefined) next.name = input.name || defaultName(input.trigger ?? automation.trigger);
    if (input.trigger) next.trigger = input.trigger;
    if (input.conditions !== undefined) next.conditions = input.conditions?.children.length ? input.conditions : null;
    if (input.actions) next.actions = input.actions;
    if (input.enabled !== undefined) next.enabled = input.enabled;
    if (next.trigger.type === 'webhook' && !next.webhookSecretHash) {
      secret = secretToken();
      next.webhookSecretHash = hashSecret(secret);
    }
    if (next.trigger.type !== 'webhook') next.webhookSecretHash = null;
  }
  // Whoever changes or re-enables an automation becomes one of the people it runs as (the
  // engine checks the creator *and* the last editor), so their access is validated now too.
  await validateAutomation(ctx, database, next.trigger, next.conditions, next.actions);
  next.nextRunAt = computeNextRunAt(next, await workspaceTimezone(ctx.db, ctx.workspaceId), new Date());
  next.updatedAt = now;
  next.updatedBy = ctx.uid;
  await ref.set(JSON.parse(JSON.stringify(next)));
  return { ok: true, automation: publicAutomation(next), ...(secret ? { webhookUrl: webhookUrl(origin, next.id, secret) } : {}) };
}

// ---------------------------------------------------------------------------
// Preview affected pages
// ---------------------------------------------------------------------------

export async function previewAffectedPages(ctx: WsContext, input: PreviewInput): Promise<{ total: number; count: number; pages: { id: string; title: string }[] }> {
  const { database, container } = await loadDatabase(ctx, input.databaseId);
  assertCanView(ctx, container);
  checkFilter(input.filter, database, 'Filter');
  const snap = await ctx.db.collection(COLLECTIONS.pages).where('databaseId', '==', database.id).where('deletedAt', '==', null).limit(5000).get();
  const rows = snap.docs
    .map((d) => ({ ...(d.data() as Page), id: d.id }))
    .filter((p) => !p.isTemplate && !p.archivedAt && canView(p, ctx.principals));
  const qctx = makeContext({ currentUserId: ctx.uid, timezone: await workspaceTimezone(ctx.db, ctx.workspaceId) });
  const matched = filterRows(rows.map(toRowRecord), input.filter, database.properties, qctx);
  return { total: rows.length, count: matched.length, pages: matched.slice(0, 20).map((r) => ({ id: r.id, title: r.title })) };
}

// ---------------------------------------------------------------------------
// Retry a failed run
// ---------------------------------------------------------------------------

export async function retryRun(ctx: WsContext, runId: string, origin?: string): Promise<{ run: AutomationRunRecord | null }> {
  const snap = await ctx.db.collection(COLLECTIONS.automationRuns).doc(runId).get();
  const prev = snap.exists ? (snap.data() as AutomationRunRecord) : null;
  if (!prev || prev.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Run not found.', 'not_found');
  if (prev.status !== 'failed') throw bad('Only failed runs can be retried.');
  const automation = await loadAutomation(ctx, prev.automationId);
  await loadEditableDatabase(ctx, automation.databaseId);
  let page: Page | null = null;
  if (prev.pageId) {
    page = await loadPage(ctx, prev.pageId).catch(() => null);
    if (!page || page.deletedAt) throw bad('The row this run was for no longer exists.');
  }
  const deps = engineDeps(ctx.admin, ctx.workspaceId, origin);
  // Retries skip trigger matching (the original change already happened) but re-check
  // conditions, access and the loop guard.
  const run = await runAutomation(
    deps,
    automation,
    {
      type: prev.triggerType,
      workspaceId: automation.workspaceId,
      databaseId: automation.databaseId,
      page,
      actorId: prev.actorId,
      depth: prev.depth,
      payload: prev.payload ?? null,
      propertyId: prev.propertyId ?? null,
    },
    { retryOf: prev.id, logConditionSkips: true }
  );
  return { run };
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

async function enabledAutomations(db: Firestore, databaseId: string): Promise<Automation[]> {
  const snap = await automationsCol(db).where('databaseId', '==', databaseId).where('enabled', '==', true).get();
  return snap.docs.map((d) => ({ ...(d.data() as Automation), id: d.id }));
}

export async function runButton(ctx: WsContext, input: RunButtonInput, origin?: string): Promise<{ ok: boolean; error: string | null; runs?: AutomationRunRecord[] }> {
  const clicker = callerAsMember(ctx);
  const deps = engineDeps(ctx.admin, ctx.workspaceId, origin);
  const page = await loadPage(ctx, input.pageId);
  assertCanEdit(ctx, page);
  if (page.deletedAt) throw new HttpError(409, 'This page is in the trash.', 'trashed');

  if (input.kind === 'block') {
    if (input.actions.some((a) => !BLOCK_ACTIONS.includes(a.type))) throw bad('Button blocks can notify, add pages, send email, call webhooks and post to Google Chat.');
    for (const a of input.actions) {
      if (a.type === 'webhook') {
        const problem = webhookUrlProblem(a.url);
        if (problem) throw bad(problem);
      }
      if (a.type === 'add_page') {
        const loaded = await loadDatabase(ctx, a.databaseId).catch(() => null);
        if (!loaded || !canEdit(loaded.container, ctx.principals)) throw bad('You can’t add pages to that database.');
      }
    }
    return runButtonBlock(deps, { hostPage: page, actions: input.actions, clicker, label: input.label });
  }

  if (!page.databaseId) throw bad('Buttons run on database rows.');
  const { database } = await loadDatabase(ctx, page.databaseId);

  if (input.kind === 'property') {
    return runButtonProperty(deps, { database, page, propertyId: input.propertyId, clicker, automations: await enabledAutomations(ctx.db, database.id) });
  }

  const automation = await loadAutomation(ctx, input.automationId);
  if (automation.databaseId !== database.id || automation.trigger.type !== 'button_clicked') throw bad('That automation isn’t a button automation for this database.');
  if (!automation.enabled) throw bad('That automation is turned off.');
  const runs = await dispatchEvent(
    deps,
    [automation],
    { type: 'button_clicked', workspaceId: ctx.workspaceId, databaseId: database.id, page, actorId: ctx.uid, depth: 0, propertyId: automation.trigger.propertyId ?? null },
    { logConditionSkips: true }
  );
  const failed = runs.find((r) => r.status === 'failed');
  return { ok: !failed, error: failed?.error ?? null, runs };
}

// ---------------------------------------------------------------------------
// Inbound webhook trigger (public route)
// ---------------------------------------------------------------------------

/**
 * Run a webhook automation if the secret matches. Returns false for every failure (unknown
 * automation, wrong secret, disabled, not a webhook trigger) so callers can answer the same
 * way and never reveal whether an automation exists.
 */
export async function runInboundWebhook(automationId: string, secret: string | null, payload: Record<string, unknown>, origin?: string): Promise<boolean> {
  const admin = await loadAdmin();
  let automation: Automation | null = null;
  if (/^[A-Za-z0-9_-]{1,128}$/.test(automationId)) {
    const snap = await admin.adminDb.collection(COLLECTIONS.automations).doc(automationId).get();
    automation = snap.exists ? ({ ...(snap.data() as Automation), id: snap.id } as Automation) : null;
  }
  const matches = webhookSecretMatches(secret, automation?.webhookSecretHash ?? null);
  if (!automation || !matches || !automation.enabled || automation.trigger.type !== 'webhook') return false;
  const deps = engineDeps(admin, automation.workspaceId, origin);
  await runAutomation(deps, automation, { type: 'webhook', workspaceId: automation.workspaceId, databaseId: automation.databaseId, page: null, actorId: null, depth: 0, payload });
  return true;
}
