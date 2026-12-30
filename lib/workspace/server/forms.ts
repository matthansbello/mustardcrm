import 'server-only';
import { randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { Database, DatabaseView, FormViewConfig, Page, WorkspaceMember } from '@/lib/workspace/shared/types';
import { resolveFormConfig } from '@/lib/workspace/shared/views/config';
import {
  formFieldDefs,
  isFormEligible,
  MAX_SUBMISSION_BYTES,
  validateSubmission,
  type FormFieldDef,
  type PublicFormDefinition,
  type SubmissionResult,
} from '@/lib/workspace/shared/views/form';
import { HttpError, memberDocId, nowIso, type Admin, type WsContext } from './context';
import { assertCanEdit, createRowAsSystem, loadPage } from './pages';

/** Public form link tokens: 32 random base62 characters (~190 bits). */
export const FORM_TOKEN = /^[A-Za-z0-9]{32}$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function generateFormToken(): string {
  let out = '';
  while (out.length < 32) {
    for (const b of randomBytes(48)) {
      // Rejection sampling keeps every character equally likely (248 = 62 × 4).
      if (b < 248) out += ALPHABET[b % 62];
      if (out.length === 32) break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

interface LoadedForm {
  view: DatabaseView;
  database: Database;
  container: Page;
  form: FormViewConfig;
}

async function loadDatabaseDoc(db: Firestore, databaseId: string, workspaceId: string): Promise<Database> {
  const snap = await db.collection(COLLECTIONS.databases).doc(databaseId).get();
  const database = snap.data() as Database | undefined;
  if (!database || database.workspaceId !== workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  return database;
}

/** A form view the signed-in caller can edit (publish settings, internal submissions). */
async function loadEditableForm(ctx: WsContext, viewId: string): Promise<LoadedForm> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(viewId)) throw new HttpError(404, 'Form not found.', 'not_found');
  const snap = await ctx.db.collection(COLLECTIONS.views).doc(viewId).get();
  const view = snap.data() as DatabaseView | undefined;
  if (!view || view.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Form not found.', 'not_found');
  if (view.type !== 'form') throw new HttpError(400, 'That view isn’t a form.', 'bad_request');
  const container = await loadPage(ctx, view.containerPageId);
  assertCanEdit(ctx, container);
  if (container.deletedAt) throw new HttpError(409, 'That database is in the trash.', 'trashed');
  if (container.archivedAt) throw new HttpError(409, 'That database is archived.', 'archived');
  const database = await loadDatabaseDoc(ctx.db, view.databaseId, ctx.workspaceId);
  if (database.containerPageId !== container.id) throw new HttpError(404, 'Form not found.', 'not_found');
  return { view, database, container, form: resolveFormConfig(database, view) };
}

/** The published form behind a public token, or a 404 (never says why, beyond "not available"). */
export async function loadPublicForm(db: Firestore, token: string): Promise<LoadedForm> {
  const unavailable = () => new HttpError(404, 'This form isn’t available. It may have been unpublished or the link has changed.', 'not_found');
  if (!FORM_TOKEN.test(token)) throw unavailable();
  const snap = await db.collection(COLLECTIONS.views).where('form.publicToken', '==', token).limit(2).get();
  if (snap.size !== 1) throw unavailable();
  const view = snap.docs[0].data() as DatabaseView;
  if (view.type !== 'form' || !view.form?.isPublic || view.form.publicToken !== token) throw unavailable();
  const database = await loadDatabaseDoc(db, view.databaseId, view.workspaceId).catch(() => {
    throw unavailable();
  });
  const containerSnap = await db.collection(COLLECTIONS.pages).doc(view.containerPageId).get();
  const container = containerSnap.data() as Page | undefined;
  if (!container || container.workspaceId !== view.workspaceId || container.id !== database.containerPageId) throw unavailable();
  if (container.deletedAt || container.archivedAt) throw unavailable();
  return { view, database, container, form: resolveFormConfig(database, view) };
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

export type PublishAction = 'publish' | 'unpublish' | 'rotate';

/**
 * Publish / unpublish a form, or issue a new link. Requires edit access to the database.
 * Unpublishing keeps the token so republishing restores the same link; "rotate" kills the
 * old link for good. Only this route may write form.isPublic / form.publicToken (rules).
 */
export async function setFormPublication(ctx: WsContext, viewId: string, action: PublishAction): Promise<FormViewConfig> {
  if (ctx.member?.role === 'guest') throw new HttpError(403, 'Guests can’t publish forms.', 'forbidden');
  const { view, form } = await loadEditableForm(ctx, viewId);
  const next: FormViewConfig = { ...form };
  if (action === 'publish') {
    next.isPublic = true;
    next.publicToken = form.publicToken && FORM_TOKEN.test(form.publicToken) ? form.publicToken : generateFormToken();
  } else if (action === 'unpublish') {
    next.isPublic = false;
  } else {
    next.publicToken = generateFormToken();
  }
  await ctx.db.collection(COLLECTIONS.views).doc(view.id).update({ form: next, updatedAt: nowIso(), updatedBy: ctx.uid });
  return next;
}

// ---------------------------------------------------------------------------
// Definitions + submissions
// ---------------------------------------------------------------------------

export function publicFormDefinition({ database, form }: LoadedForm): PublicFormDefinition {
  const fields = formFieldDefs(database.properties, form, 'public');
  const hasHiddenFileFields = form.fields.some((f) => {
    const p = database.properties[f.propertyId];
    return !!p && p.type === 'files' && !isFormEligible(p, 'public');
  });
  return {
    title: form.title || database.title || 'Untitled form',
    description: form.description,
    submitMessage: form.submitMessage || 'Thanks! Your response has been recorded.',
    databaseTitle: database.title || 'Untitled database',
    fields,
    hasHiddenFileFields,
  };
}

/** A context for writes made on behalf of a public form (no signed-in user). */
function systemContext(admin: Admin, workspaceId: string, actor: string): WsContext {
  return {
    admin,
    db: admin.adminDb,
    uid: actor,
    email: '',
    name: 'Form',
    picture: null,
    workspaceId,
    member: null,
    principals: [],
    requestId: Math.random().toString(36).slice(2, 10),
  };
}

export type SubmitOutcome = { ok: true; rowId: string; message: string } | Extract<SubmissionResult, { ok: false }>;

export async function submitPublicForm(admin: Admin, loaded: LoadedForm, answers: unknown): Promise<SubmitOutcome> {
  const fields = formFieldDefs(loaded.database.properties, loaded.form, 'public');
  if (!fields.length) throw new HttpError(409, 'This form has no questions yet.', 'empty_form');
  const result = validateSubmission(fields, answers, { audience: 'public' });
  if (!result.ok) return result;
  const ctx = systemContext(admin, loaded.view.workspaceId, 'form');
  const page = await createRowAsSystem(ctx, loaded.database, loaded.container, {
    title: result.title,
    properties: result.properties,
    source: { kind: 'form', id: loaded.view.id },
  });
  return { ok: true, rowId: page.id, message: publicFormDefinition(loaded).submitMessage };
}

/** Which of the uids picked in person questions are active members of the workspace. */
async function activeMemberIds(ctx: WsContext, fields: FormFieldDef[], answers: unknown): Promise<Set<string>> {
  const input = answers && typeof answers === 'object' && !Array.isArray(answers) ? (answers as Record<string, unknown>) : {};
  const uids = new Set<string>();
  for (const f of fields) {
    if (f.type !== 'person' || !Array.isArray(input[f.propertyId])) continue;
    for (const u of input[f.propertyId] as unknown[]) if (typeof u === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(u)) uids.add(u);
  }
  if (!uids.size || uids.size > 100) return new Set();
  const snaps = await ctx.db.getAll(...[...uids].map((u) => ctx.db.collection(COLLECTIONS.members).doc(memberDocId(ctx.workspaceId, u))));
  return new Set(
    snaps
      .map((s) => s.data() as WorkspaceMember | undefined)
      .filter((m): m is WorkspaceMember => !!m && m.status === 'active')
      .map((m) => m.uid)
  );
}

/** In-app submission by a signed-in member with edit access to the database. */
export async function submitInternalForm(ctx: WsContext, viewId: string, answers: unknown): Promise<SubmitOutcome> {
  const loaded = await loadEditableForm(ctx, viewId);
  const fields: FormFieldDef[] = formFieldDefs(loaded.database.properties, loaded.form, 'internal');
  if (!fields.length) throw new HttpError(409, 'This form has no questions yet.', 'empty_form');
  const needsMembers = fields.some((f) => f.type === 'person');
  const result = validateSubmission(fields, answers, { audience: 'internal', memberIds: needsMembers ? await activeMemberIds(ctx, fields, answers) : undefined });
  if (!result.ok) return result;
  const page = await createRowAsSystem(ctx, loaded.database, loaded.container, {
    title: result.title,
    properties: result.properties,
    source: { kind: 'form', id: loaded.view.id },
  });
  return { ok: true, rowId: page.id, message: loaded.form.submitMessage || 'Thanks! Your response has been recorded.' };
}

// ---------------------------------------------------------------------------
// Abuse protection for the public route
// ---------------------------------------------------------------------------

const WINDOW_MS = 10 * 60_000;
const MAX_PER_WINDOW = 20;
/**
 * Per-IP submission counter. In-memory and therefore per server instance: with several
 * instances (or after a restart) the effective limit is higher. Good enough to blunt casual
 * spam; a shared store (Firestore / Redis) would be needed for a hard limit.
 */
const hits = new Map<string, number[]>();

export function checkRateLimit(key: string, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) {
    // Drop idle keys so the map can't grow without bound.
    for (const [k, ts] of hits) if (!ts.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  }
  return true;
}

export function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim().slice(0, 64) || 'unknown';
  return (request.headers.get('x-real-ip') || 'unknown').slice(0, 64);
}

/** Read a JSON body of at most `max` bytes (streams, so a huge body is never buffered). */
export async function readCappedJson(request: Request, max = MAX_SUBMISSION_BYTES): Promise<unknown> {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > max) throw new HttpError(413, 'That submission is too large.', 'too_large');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Invalid JSON body.', 'bad_request');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, 'That submission is too large.', 'too_large');
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON body.', 'bad_request');
  }
}
