/**
 * Running the AI autofill property (notionprd.md §9.2.3). Framework-free: the Cloud Functions
 * trigger and "Fill all rows" job (functions-workspace/src/ai.ts), the automations AiPort and
 * the Generate button's route (app/api/ws/ai/autofill) all call `runAutofill`.
 *
 * Order of checks, all before any content reaches the model:
 *   workspace AI switch → row not deleted / not excluded (page or ancestor) / teamspace on
 *   (and, for a person's request, that they can view the row) → monthly limits for the
 *   workspace and the person charged → model configured.
 * Everything from the row goes into the prompt through dataBlock(). Values are written to
 * `properties[id]` plus `computed.aiAutofill[id]`; a generation whose source hash matches the
 * stored one is skipped, which is also what stops the trigger from re-firing on its own write.
 */
import * as Y from 'yjs';
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../shared/config';
import {
  autofillInputsEmpty,
  autofillMetaOf,
  autofillSourceHash,
  autofillSources,
  autofillTaskInstructions,
  autofillUserMessage,
  parseAutofillValue,
  isAiAutofill,
  type AiAutofillDef,
  type AutofillInputs,
} from '../../shared/aiAutofill';
import { valueToText } from '../../shared/query/values';
import type { AiAutofillMeta, Database, Page, Principal, PropertyDef, PropertyValue, Workspace } from '../../shared/types';
import { deriveContent } from '../derive';
import { readSnapshot, type WsBucket } from '../snapshot';
import { AI_BLOCK_MESSAGE, createAiAccessChecker, type AiAccessChecker } from './access';
import { dataBlock, systemPrompt } from './prompts';
import { AiUnavailableError, type AiProvider, type AiUsage } from './provider';
import { AI_LIMIT_MESSAGE, aiLimitsOf, limitReached, readUsage, recordAiUsage, usageMonth, type UsageSnapshot } from './usage';
import { getAiProvider } from './index';

export type AutofillStatus = 'filled' | 'skipped' | 'empty' | 'blocked' | 'error';

export interface AutofillOutcome {
  propertyId: string;
  status: AutofillStatus;
  /** Machine-readable reason for blocked / error (ai_disabled, ai_excluded, ai_limit, ai_unavailable…). */
  code?: string;
  message?: string;
  value?: PropertyValue;
}

/** Everything runAutofill reads or writes, so tests can run it without Firestore. */
export interface AutofillStore {
  workspace(workspaceId: string): Promise<Workspace | null>;
  database(databaseId: string): Promise<Database | null>;
  pageText(page: Page): Promise<string>;
  memberNames(workspaceId: string, uids: string[]): Promise<Map<string, string>>;
  usage(workspaceId: string, uid: string | null, month: string): Promise<UsageSnapshot>;
  access(principals: Principal[] | null): AiAccessChecker;
  write(page: Page, updates: { propertyId: string; value?: PropertyValue; meta: AiAutofillMeta }[]): Promise<void>;
  record(input: { workspaceId: string; uid: string | null; usage: AiUsage; timeZone: string }): Promise<void>;
}

export interface RunAutofillInput {
  page: Page;
  /** Which ai_autofill properties; all of the row's database when omitted. */
  propertyIds?: string[];
  /** The person charged for usage (the row's last editor, the job's creator, the clicker). */
  actorUid: string | null;
  /** A person's own request: also checks they can view the row. Null for system work. */
  principals?: Principal[] | null;
  /** Regenerate even when the inputs haven't changed (the Generate button). */
  force?: boolean;
  /** Skip the monthly-limit check (the caller already ran requireAi). */
  limitsChecked?: boolean;
  /** Only properties with auto-update on (the row trigger). */
  autoOnly?: boolean;
  database?: Database;
  provider?: AiProvider;
  now?: Date;
}

/** Max page characters sent for one generation (autofill wants the gist, not the whole page). */
const PAGE_TEXT_LIMIT = 20_000;

export function firestoreAutofillStore(db: Firestore, bucket: WsBucket | null): AutofillStore {
  return {
    async workspace(id) {
      const s = await db.collection(COLLECTIONS.workspaces).doc(id).get();
      return s.exists ? (s.data() as Workspace) : null;
    },
    async database(id) {
      const s = await db.collection(COLLECTIONS.databases).doc(id).get();
      return s.exists ? ({ ...(s.data() as Database), id: s.id } as Database) : null;
    },
    async pageText(page) {
      if (!bucket) return page.plainTextPreview || '';
      const { state } = await readSnapshot(bucket, page.id);
      if (!state.byteLength) return '';
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, state);
        return deriveContent(doc).plainText;
      } finally {
        doc.destroy();
      }
    },
    async memberNames(workspaceId, uids) {
      const names = new Map<string, string>();
      const list = [...new Set(uids)].filter(Boolean).slice(0, 50);
      if (!list.length) return names;
      const snaps = await db.getAll(...list.map((u) => db.collection(COLLECTIONS.members).doc(`${workspaceId}_${u}`)));
      snaps.forEach((s) => s.exists && names.set(String(s.get('uid')), String(s.get('displayName') || s.get('email') || 'Someone')));
      return names;
    },
    usage: (workspaceId, uid, month) => readUsage(db, workspaceId, uid, month),
    access: (principals) => createAiAccessChecker(db, principals),
    async write(page, updates) {
      if (!updates.length) return;
      const args: unknown[] = [];
      for (const u of updates) {
        if (u.value !== undefined) args.push(new FieldPath('properties', u.propertyId), u.value);
        args.push(new FieldPath('computed', 'aiAutofill', u.propertyId), u.meta);
      }
      const ref = db.collection(COLLECTIONS.pages).doc(page.id);
      // Variadic (field, value, …) form: property ids are used as path segments verbatim.
      // lastEditedAt / updatedBy are left alone so the write isn't mistaken for a user edit.
      await (ref.update as (...a: unknown[]) => Promise<unknown>)(...args);
    },
    record: ({ workspaceId, uid, usage, timeZone }) => recordAiUsage(db, { workspaceId, uid, feature: 'autofill', usage, timeZone }),
  };
}

function todayIn(timeZone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

async function buildInputs(store: AutofillStore, page: Page, def: AiAutofillDef, schema: Record<string, PropertyDef>, pageText: () => Promise<string>): Promise<AutofillInputs> {
  const sources = autofillSources(def, schema).filter((p) => p.type !== 'title');
  const personIds: string[] = [];
  for (const p of sources) {
    const v = page.properties?.[p.id];
    if ((p.type === 'person' || p.type === 'created_by' || p.type === 'last_edited_by') && Array.isArray(v)) personIds.push(...v.filter((x): x is string => typeof x === 'string'));
  }
  if (sources.some((p) => p.type === 'created_by')) personIds.push(page.createdBy);
  if (sources.some((p) => p.type === 'last_edited_by')) personIds.push(page.lastEditedBy);
  const names = personIds.length ? await store.memberNames(page.workspaceId, personIds) : new Map<string, string>();
  const ctx = { userName: (uid: string) => names.get(uid) || 'Someone' };
  const raw = (p: PropertyDef): unknown => {
    switch (p.type) {
      case 'created_time':
        return page.createdAt;
      case 'last_edited_time':
        return page.lastEditedAt;
      case 'created_by':
        return [page.createdBy];
      case 'last_edited_by':
        return [page.lastEditedBy];
      case 'unique_id':
        return page.rowNumber ?? null;
      default:
        return page.properties?.[p.id] ?? null;
    }
  };
  return {
    title: page.title || '',
    sources: sources.map((p) => ({ name: p.name, text: valueToText(raw(p), p, ctx) })),
    pageText: def.includePageContent ? (await pageText()).slice(0, PAGE_TEXT_LIMIT) : null,
  };
}

const blockedAll = (defs: AiAutofillDef[], code: string, message: string): AutofillOutcome[] => defs.map((d) => ({ propertyId: d.id, status: 'blocked', code, message }));

/** Generate (or skip) the row's ai_autofill values. Never throws for expected refusals. */
export async function runAutofill(store: AutofillStore, input: RunAutofillInput): Promise<AutofillOutcome[]> {
  const { page } = input;
  const now = input.now ?? new Date();
  if (!page.databaseId) return [];
  const database = input.database ?? (await store.database(page.databaseId));
  if (!database) return [];
  const schema = database.properties ?? {};
  const wanted = input.propertyIds ? new Set(input.propertyIds) : null;
  const defs = Object.values(schema).filter((p): p is AiAutofillDef => isAiAutofill(p) && (!wanted || wanted.has(p.id)) && (!input.autoOnly || p.autoUpdate !== false));
  if (!defs.length) return [];

  const workspace = await store.workspace(page.workspaceId);
  if (!workspace) return blockedAll(defs, 'not_found', 'Workspace not found.');
  if (workspace.settings?.aiEnabled === false) return blockedAll(defs, 'ai_disabled', 'AI is turned off for this workspace.');
  const timeZone = workspace.settings?.timezone || DEFAULT_TIMEZONE;

  const blocked = await store.access(input.principals ?? null).check(page);
  if (blocked) {
    const outcomes = blockedAll(defs, `ai_${blocked}`, AI_BLOCK_MESSAGE[blocked]);
    // Leave a visible reason on the row (not for no_access: that would tell a stranger something).
    if (blocked !== 'no_access' && blocked !== 'deleted') {
      const updates = defs
        .filter((d) => autofillMetaOf(page, d.id)?.error !== AI_BLOCK_MESSAGE[blocked])
        .map((d) => ({ propertyId: d.id, meta: { ...(autofillMetaOf(page, d.id) ?? { sourceHash: '', generatedAt: now.toISOString() }), error: AI_BLOCK_MESSAGE[blocked] } }));
      await store.write(page, updates).catch(() => undefined);
    }
    return outcomes;
  }

  // Page text is read once, lazily, only if some def needs it and its config changed.
  let textPromise: Promise<string> | null = null;
  const pageText = () => (textPromise ??= store.pageText(page).catch(() => page.plainTextPreview || ''));

  const outcomes: AutofillOutcome[] = [];
  const updates: { propertyId: string; value?: PropertyValue; meta: AiAutofillMeta }[] = [];
  const pending: { def: AiAutofillDef; inputs: AutofillInputs; hash: string }[] = [];

  for (const def of defs) {
    const inputs = await buildInputs(store, page, def, schema, pageText);
    const hash = autofillSourceHash(def, inputs);
    const meta = autofillMetaOf(page, def.id);
    if (!input.force && meta && meta.sourceHash === hash && !meta.error) {
      outcomes.push({ propertyId: def.id, status: 'skipped' });
      continue;
    }
    if (autofillInputsEmpty(inputs)) {
      // Nothing to work from: clear the value without asking the model.
      updates.push({ propertyId: def.id, value: null, meta: { sourceHash: hash, generatedAt: now.toISOString(), error: null } });
      outcomes.push({ propertyId: def.id, status: 'empty', value: null });
      continue;
    }
    if (def.task === 'classify' && !(def.options ?? []).length) {
      const message = 'Add at least one option to classify into.';
      updates.push({ propertyId: def.id, meta: { sourceHash: '', generatedAt: now.toISOString(), error: message } });
      outcomes.push({ propertyId: def.id, status: 'error', code: 'ai_config', message });
      continue;
    }
    pending.push({ def, inputs, hash });
  }

  if (pending.length) {
    let stop: { code: string; message: string } | null = null;
    if (!input.limitsChecked) {
      const usage = await store.usage(page.workspaceId, input.actorUid, usageMonth(now, timeZone));
      const reached = limitReached(usage, aiLimitsOf(workspace), !!input.actorUid);
      if (reached) stop = { code: 'ai_limit', message: AI_LIMIT_MESSAGE[reached] };
    }
    let provider: AiProvider | null = input.provider ?? null;
    if (!stop && !provider) {
      try {
        provider = getAiProvider();
      } catch (err) {
        if (!(err instanceof AiUnavailableError)) throw err;
        stop = { code: 'ai_unavailable', message: 'AI is not set up yet. An admin needs to add a Gemini API key.' };
      }
    }
    if (stop || !provider) {
      const s = stop ?? { code: 'ai_unavailable', message: 'AI is not available.' };
      for (const p of pending) outcomes.push({ propertyId: p.def.id, status: 'blocked', code: s.code, message: s.message });
    } else {
      const today = todayIn(timeZone, now);
      for (const { def, inputs, hash } of pending) {
        try {
          const res = await provider.generate({
            tier: 'fast',
            system: systemPrompt(autofillTaskInstructions(def, today)),
            messages: [{ role: 'user', text: autofillUserMessage(def, inputs, (label, content) => dataBlock(label, content)) }],
            temperature: def.task === 'summary' || def.task === 'custom' || def.task === 'translate' ? 0.4 : 0,
            maxOutputTokens: def.task === 'summary' || def.task === 'translate' || def.task === 'custom' ? 600 : 100,
          });
          await store.record({ workspaceId: page.workspaceId, uid: input.actorUid, usage: res.usage, timeZone }).catch(() => undefined);
          if (res.finishReason === 'blocked') {
            const message = 'The AI declined to answer for this row.';
            updates.push({ propertyId: def.id, meta: { sourceHash: hash, generatedAt: now.toISOString(), error: message } });
            outcomes.push({ propertyId: def.id, status: 'error', code: 'ai_blocked', message });
            continue;
          }
          const value = parseAutofillValue(def, res.text);
          updates.push({ propertyId: def.id, value, meta: { sourceHash: hash, generatedAt: now.toISOString(), error: null } });
          outcomes.push({ propertyId: def.id, status: 'filled', value });
        } catch (err) {
          const message = err instanceof Error ? err.message.slice(0, 300) : 'The AI request failed.';
          updates.push({ propertyId: def.id, meta: { sourceHash: '', generatedAt: now.toISOString(), error: 'The AI request failed. Try again.' } });
          outcomes.push({ propertyId: def.id, status: 'error', code: 'ai_failed', message });
        }
      }
    }
  }

  await store.write(page, updates);
  return outcomes;
}

/** Convenience for Firestore callers. */
export function runAutofillWithFirestore(db: Firestore, bucket: WsBucket | null, input: RunAutofillInput) {
  return runAutofill(firestoreAutofillStore(db, bucket), input);
}

/** First blocking/error outcome as a message, for callers that surface one (port, button). */
export function autofillFailure(outcomes: AutofillOutcome[]): AutofillOutcome | null {
  return outcomes.find((o) => o.status === 'blocked' || o.status === 'error') ?? null;
}
