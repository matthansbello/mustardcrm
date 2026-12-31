import 'server-only';
/**
 * Generate (notionprd.md §9.2.4) and smart search (§9.2.7) on the server. The model only gets
 * what the caller may see: database schemas are read only for databases whose container page
 * passes the AI access check (view permission, inherited "AI excluded", teamspace switch).
 * Prompt building, output validation and conversion live in lib/workspace/core/ai.
 */
import { z } from 'zod';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '@/lib/workspace/shared/config';
import { canEdit } from '@/lib/workspace/shared/permissions';
import { parentRefSchema, type ParentRef } from '@/lib/workspace/shared/schemas';
import type { Database, Page, WorkspaceMember } from '@/lib/workspace/shared/types';
import { AI_BLOCK_MESSAGE } from '@/lib/workspace/core/ai/access';
import {
  convertGeneratedRows,
  databasePrompt,
  databaseProposalSchema,
  generatedRowsSchema,
  generateFormula,
  normalizeDatabaseProposal,
  proposalToTemplate,
  rowsPrompt,
  type DatabaseProposal,
  type FormulaGeneration,
  type RowsConversion,
} from '@/lib/workspace/core/ai/generate';
import { AiOutputError, type AiMessage, type AiUsage } from '@/lib/workspace/core/ai/provider';
import { smartSearchOutputSchema, smartSearchPrompt, toSmartSearchResult, type SearchableDatabase, type SmartSearchResult } from '@/lib/workspace/core/ai/smartSearch';
import { HttpError, type WsContext } from '../context';
import { installTemplateDefinition } from '../templates';
import type { AiGuard } from './guard';

// --- Request schemas ---------------------------------------------------------------------

export const generateDatabaseSchema = z.object({ description: z.string().trim().min(3, 'Describe the database first.').max(2000) });
export const createGeneratedDatabaseSchema = z.object({ proposal: databaseProposalSchema, parent: parentRefSchema });
export const generateRowsSchema = z.object({
  databaseId: z.string().min(1).max(128),
  text: z.string().trim().min(1, 'Paste some text or a list first.').max(40_000, 'That text is too long (40,000 characters at most).'),
});
export const generateFormulaSchema = z.object({
  databaseId: z.string().min(1).max(128),
  propertyId: z.string().max(128).nullable().optional(),
  request: z.string().trim().min(3, 'Describe what the formula should do.').max(1000),
});
export const smartSearchSchema = z.object({ query: z.string().trim().min(2).max(500) });

// --- Helpers -------------------------------------------------------------------------------

const timeZoneOf = (guard: AiGuard) => guard.timeZone || DEFAULT_TIMEZONE;

async function recordAll(guard: AiGuard, usages: AiUsage[]) {
  for (const u of usages) await guard.record(u);
}

/** A database and its container, after the AI access check on the container (rows inherit its ACL). */
export async function loadDatabaseForAi(ctx: WsContext, guard: AiGuard, databaseId: string, opts: { edit?: boolean } = {}): Promise<{ database: Database; container: Page }> {
  const dbSnap = await ctx.db.collection(COLLECTIONS.databases).doc(databaseId).get();
  const database = dbSnap.exists ? ({ ...(dbSnap.data() as Database), id: dbSnap.id } as Database) : null;
  if (!database || database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  const pageSnap = await ctx.db.collection(COLLECTIONS.pages).doc(database.containerPageId).get();
  const container = pageSnap.exists ? (pageSnap.data() as Page) : null;
  if (!container || container.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  const blocked = await guard.access.check(container);
  if (blocked) throw new HttpError(blocked === 'no_access' ? 404 : 403, AI_BLOCK_MESSAGE[blocked], `ai_${blocked}`);
  if (opts.edit && (!canEdit(container, ctx.principals) || container.locked)) throw new HttpError(403, 'You need edit access to add rows to this database.', 'forbidden');
  return { database, container };
}

async function activeMembers(ctx: WsContext): Promise<WorkspaceMember[]> {
  const snap = await ctx.db.collection(COLLECTIONS.members).where('workspaceId', '==', ctx.workspaceId).limit(1000).get();
  return snap.docs.map((d) => d.data() as WorkspaceMember).filter((m) => m.status === 'active');
}

// --- Database from a description -------------------------------------------------------------

export async function proposeDatabase(guard: AiGuard, description: string, signal?: AbortSignal): Promise<DatabaseProposal> {
  const prompt = databasePrompt(description, new Date(), timeZoneOf(guard));
  const { value, usage } = await guard.provider.generateObject(
    { tier: 'smart', system: prompt.system, messages: [{ role: 'user', text: prompt.message }], temperature: 0.4, signal },
    databaseProposalSchema
  );
  await guard.record(usage);
  const proposal = normalizeDatabaseProposal(value);
  if (!proposal.properties.length) throw new AiOutputError('The AI didn’t propose any usable properties. Try describing the database in more detail.');
  return proposal;
}

/** Create a confirmed proposal (no model call). Re-validated; placement checked by createPage. */
export async function createGeneratedDatabase(ctx: WsContext, input: z.infer<typeof databaseProposalSchema>, parent: ParentRef): Promise<{ rootPageId: string; page: Page }> {
  if (!ctx.member || ctx.member.role === 'guest') throw new HttpError(403, 'Guests can’t create databases.', 'forbidden');
  const proposal = normalizeDatabaseProposal(input);
  if (!proposal.properties.length && !proposal.rows.length) throw new HttpError(400, 'The database needs at least one property.', 'bad_request');
  const tzSnap = await ctx.db.collection(COLLECTIONS.workspaces).doc(ctx.workspaceId).get();
  const timezone = (tzSnap.get('settings.timezone') as string | undefined) || DEFAULT_TIMEZONE;
  return installTemplateDefinition(ctx, proposalToTemplate(proposal, { now: new Date(), timezone }), parent);
}

// --- Rows from text --------------------------------------------------------------------------

export async function proposeRows(ctx: WsContext, guard: AiGuard, databaseId: string, text: string, signal?: AbortSignal): Promise<RowsConversion> {
  const { database } = await loadDatabaseForAi(ctx, guard, databaseId, { edit: true });
  const prompt = rowsPrompt(database, text, new Date(), timeZoneOf(guard));
  const { value, usage } = await guard.provider.generateObject(
    { tier: 'fast', system: prompt.system, messages: [{ role: 'user', text: prompt.message }], temperature: 0.1, signal },
    generatedRowsSchema
  );
  await guard.record(usage);
  return convertGeneratedRows(database, value.rows, await activeMembers(ctx));
}

// --- Formula from plain English -----------------------------------------------------------------

export async function writeFormula(ctx: WsContext, guard: AiGuard, input: z.infer<typeof generateFormulaSchema>, signal?: AbortSignal): Promise<Omit<FormulaGeneration, 'usages'>> {
  const { database } = await loadDatabaseForAi(ctx, guard, input.databaseId);
  try {
    const res = await generateFormula(guard.provider, { schema: database.properties, propertyId: input.propertyId ?? null, request: input.request, signal });
    await recordAll(guard, res.usages);
    const { usages: _usages, ...rest } = res;
    return rest;
  } catch (err) {
    const usages = (err as { usages?: AiUsage[] }).usages;
    if (usages) await recordAll(guard, usages);
    throw err;
  }
}

// --- Smart search ---------------------------------------------------------------------------------

/** Most databases whose schemas go into one prompt (most recently edited first). */
const MAX_SEARCH_DATABASES = 40;

export async function searchableDatabases(ctx: WsContext, guard: AiGuard): Promise<SearchableDatabase[]> {
  const snap = await ctx.db.collection(COLLECTIONS.databases).where('workspaceId', '==', ctx.workspaceId).limit(400).get();
  const dbs = snap.docs.map((d) => ({ ...(d.data() as Database), id: d.id }));
  const containerIds = [...new Set(dbs.map((d) => d.containerPageId).filter(Boolean))];
  const containers = new Map<string, Page>();
  for (let i = 0; i < containerIds.length; i += 100) {
    const refs = containerIds.slice(i, i + 100).map((id) => ctx.db.collection(COLLECTIONS.pages).doc(id));
    for (const s of await ctx.db.getAll(...refs)) if (s.exists) containers.set(s.id, s.data() as Page);
  }
  const allowed: { db: Database; container: Page }[] = [];
  for (const db of dbs) {
    const container = containers.get(db.containerPageId);
    if (!container || container.workspaceId !== ctx.workspaceId || container.archivedAt) continue;
    if (await guard.access.check(container)) continue; // no access, AI-excluded, teamspace off, trashed
    allowed.push({ db, container });
  }
  return allowed
    .sort((a, b) => String(b.container.lastEditedAt ?? '').localeCompare(String(a.container.lastEditedAt ?? '')))
    .slice(0, MAX_SEARCH_DATABASES)
    .map(({ db }) => ({ id: db.id, title: db.title, properties: db.properties, propertyOrder: db.propertyOrder ?? [], containerPageId: db.containerPageId }));
}

export interface SmartSearchResponse {
  result: (SmartSearchResult & { containerPageId: string; title: string }) | null;
  message?: string;
}

/** Query → validated filter. One retry feeds the validation errors back to the model. */
export async function smartSearch(ctx: WsContext, guard: AiGuard, query: string, signal?: AbortSignal): Promise<SmartSearchResponse> {
  const databases = await searchableDatabases(ctx, guard);
  if (!databases.length) return { result: null, message: 'There are no databases AI can search for you yet.' };
  const members = await activeMembers(ctx);
  const prompt = smartSearchPrompt(query, databases, new Date(), timeZoneOf(guard));
  const messages: AiMessage[] = [{ role: 'user', text: prompt.message }];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { value, usage } = await guard.provider.generateObject({ tier: 'fast', system: prompt.system, messages, temperature: 0, signal }, smartSearchOutputSchema);
    await guard.record(usage);
    const conv = toSmartSearchResult(value, databases, { uid: ctx.uid, members });
    if (conv.ok) {
      const db = databases.find((d) => d.id === conv.result.databaseId)!;
      return { result: { ...conv.result, containerPageId: db.containerPageId ?? '', title: db.title || 'Untitled' } };
    }
    if (conv.notFound) return { result: null, message: 'No database matches that question. Try naming the database or its properties.' };
    if (attempt === 1) {
      messages.push({ role: 'model', text: JSON.stringify(value) });
      messages.push({ role: 'user', text: `That answer has problems:\n- ${conv.errors.slice(0, 6).join('\n- ')}\nReturn a corrected JSON answer.` });
    }
  }
  return { result: null, message: 'AI couldn’t turn that into a filter. Try rephrasing, e.g. “tasks assigned to me due this week”.' };
}
