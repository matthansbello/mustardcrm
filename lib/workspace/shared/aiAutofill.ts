/**
 * AI autofill property (notionprd.md §9.2.3): the pure parts shared by the client (query
 * schema, settings UI), the Next.js routes and the Cloud Functions (prompting, hashing,
 * parsing). Framework-free; relative imports only (bundled by functions-workspace).
 *
 * The generated value lives in `page.properties[id]` like a stored value (text, an option id
 * for classify, a number, or a DateValue); `page.computed.aiAutofill[id]` holds the
 * server-written AiAutofillMeta (source hash, time, last error).
 */
import type { AiAutofillMeta, AiAutofillTask, DateValue, Page, PropertyDef, PropertyType, PropertyValue, SelectOption } from './types';

export type AiAutofillDef = PropertyDef & { type: 'ai_autofill' };
type Schema = Record<string, PropertyDef>;

export const AI_AUTOFILL_TASKS: { id: AiAutofillTask; label: string; hint: string }[] = [
  { id: 'summary', label: 'Summary', hint: 'A short summary of the row' },
  { id: 'keywords', label: 'Keywords', hint: 'A comma-separated list of keywords' },
  { id: 'classify', label: 'Classify', hint: 'Pick one of your options' },
  { id: 'sentiment', label: 'Sentiment', hint: 'Positive, Negative, Neutral or Mixed' },
  { id: 'translate', label: 'Translate', hint: 'Translate the sources into a language' },
  { id: 'extract_number', label: 'Extract a number', hint: 'e.g. an amount or a quantity' },
  { id: 'extract_date', label: 'Extract a date', hint: 'e.g. a deadline mentioned in the text' },
  { id: 'custom', label: 'Custom', hint: 'Follow your own instructions' },
];

export const SENTIMENT_LABELS = ['Positive', 'Negative', 'Neutral', 'Mixed'] as const;

/**
 * Property types that may feed an autofill. Relations and rollups (and formulas, which can
 * read through them) would pull another database's content into this row's prompt, so they
 * are refused; so are other AI properties (chains) and buttons (no value).
 */
export const AI_AUTOFILL_DISALLOWED_SOURCES: ReadonlySet<PropertyType> = new Set<PropertyType>(['relation', 'rollup', 'formula', 'ai_autofill', 'button']);

export function isAllowedAutofillSource(prop: PropertyDef | undefined | null): boolean {
  return !!prop && !AI_AUTOFILL_DISALLOWED_SOURCES.has(prop.type);
}

/** The def's sources that still exist and are allowed (stale ids and refused types dropped). */
export function autofillSources(def: AiAutofillDef, schema: Schema): PropertyDef[] {
  const seen = new Set<string>();
  const out: PropertyDef[] = [];
  for (const id of def.sourcePropertyIds ?? []) {
    const p = schema[id];
    if (!p || seen.has(id) || p.id === def.id || !isAllowedAutofillSource(p)) continue;
    seen.add(id);
    out.push(p);
  }
  return out;
}

export function isAiAutofill(prop: PropertyDef | undefined | null): prop is AiAutofillDef {
  return !!prop && prop.type === 'ai_autofill';
}

/** The definition an ai_autofill value behaves as for filters, sorts, grouping and display. */
export function aiAutofillResultDef(def: AiAutofillDef): PropertyDef {
  const base = { id: def.id, name: def.name, ...(def.description ? { description: def.description } : {}) };
  switch (def.task) {
    case 'classify':
      return { ...base, type: 'select', options: def.options ?? [] };
    case 'extract_number':
      return { ...base, type: 'number', format: 'number' };
    case 'extract_date':
      return { ...base, type: 'date', includeTime: false, dateFormat: 'short' };
    default:
      return { ...base, type: 'text' };
  }
}

/**
 * Query schema with every ai_autofill property replaced by its result definition. Returns the
 * same object when there are none. Never save the result back to the database.
 */
export function applyAiAutofillSchema<S extends Schema>(schema: S): S {
  let out: Schema | null = null;
  for (const [id, prop] of Object.entries(schema)) {
    if (!isAiAutofill(prop)) continue;
    out ??= { ...schema };
    out[id] = aiAutofillResultDef(prop);
  }
  return (out ?? schema) as S;
}

// ---------------------------------------------------------------------------
// Inputs and hashing
// ---------------------------------------------------------------------------

export interface AutofillInputs {
  title: string;
  /** Source property name → its value as text ('' when empty). In source order. */
  sources: { name: string; text: string }[];
  /** Page body as plain text; null when the def doesn't include page content. */
  pageText: string | null;
}

export function autofillInputsEmpty(inputs: AutofillInputs): boolean {
  return !inputs.title.trim() && inputs.sources.every((s) => !s.text.trim()) && !(inputs.pageText ?? '').trim();
}

/** 53-bit string hash (cyrb53): deterministic, fast, no crypto dependency (client + server). */
export function stableHash(text: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Hash of everything a generation depends on: the def's configuration (task, instructions,
 * language, options, sources) and the inputs. Same hash ⇒ the stored value is up to date.
 */
export function autofillSourceHash(def: AiAutofillDef, inputs: AutofillInputs): string {
  const config = {
    t: def.task,
    i: (def.instructions ?? '').trim(),
    l: def.task === 'translate' ? (def.language ?? '') : '',
    o: def.task === 'classify' ? (def.options ?? []).map((o) => `${o.id}:${o.name}`) : [],
    p: def.includePageContent,
  };
  return stableHash(JSON.stringify({ config, title: inputs.title, sources: inputs.sources, page: inputs.pageText ?? null }));
}

/** Last generation metadata for `propertyId` on a row. */
export function autofillMetaOf(page: Pick<Page, 'computed'> | null | undefined, propertyId: string): AiAutofillMeta | null {
  const all = (page?.computed as { aiAutofill?: Record<string, AiAutofillMeta> } | undefined)?.aiAutofill;
  const meta = all?.[propertyId];
  return meta && typeof meta === 'object' ? meta : null;
}

type RowLike = Pick<Page, 'title' | 'properties' | 'lastEditedAt'>;

/**
 * Whether a row write may have changed what `def` is generated from (the trigger's cheap
 * pre-filter; the source hash decides for sure). Server writes of the generated value or
 * `computed` never count, which is what stops a fill from re-triggering itself. Content saves
 * show up as a new `lastEditedAt` with title and properties unchanged.
 */
export function autofillInputsMayHaveChanged(def: AiAutofillDef, schema: Schema, before: RowLike | null, after: RowLike): boolean {
  if (!before) return true;
  if ((before.title ?? '') !== (after.title ?? '')) return true;
  for (const p of autofillSources(def, schema)) {
    if (JSON.stringify(before.properties?.[p.id] ?? null) !== JSON.stringify(after.properties?.[p.id] ?? null)) return true;
  }
  if (def.includePageContent && before.lastEditedAt !== after.lastEditedAt) {
    // Property edits also bump lastEditedAt; only an edit that left every property alone is content.
    const propsSame = JSON.stringify(before.properties ?? {}) === JSON.stringify(after.properties ?? {});
    if (propsSame) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

const TASK_INSTRUCTIONS: Record<AiAutofillTask, (def: AiAutofillDef, today: string) => string> = {
  summary: () => 'Write a concise summary (at most 2 sentences) of the row. Reply with the summary only.',
  keywords: () => 'List 3 to 8 short keywords or key phrases for the row, separated by commas. Reply with the list only.',
  classify: (def) =>
    `Classify the row into exactly one of these categories: ${(def.options ?? []).map((o) => JSON.stringify(o.name)).join(', ')}. ` +
    'Reply with the category name only, exactly as written. If none fits, reply "None".',
  sentiment: () => `Judge the overall sentiment of the row. Reply with exactly one word: ${SENTIMENT_LABELS.join(', ')}.`,
  translate: (def) => `Translate the row's text into ${def.language || 'English'}. Reply with the translation only, keeping names unchanged.`,
  extract_number: () => 'Extract the single most relevant number from the row (digits only, "." as decimal separator, no units or thousands separators). If there is none, reply "None".',
  extract_date: (_def, today) =>
    `Extract the single most relevant date from the row as YYYY-MM-DD. Today is ${today}; resolve relative dates ("next Friday") from it. If there is none, reply "None".`,
  custom: () => 'Follow the instructions below for this row. Reply with the result only, as plain text.',
};

export function autofillTaskInstructions(def: AiAutofillDef, today: string): string {
  const base = TASK_INSTRUCTIONS[def.task]?.(def, today) ?? TASK_INSTRUCTIONS.custom(def, today);
  const extra = (def.instructions ?? '').trim();
  return [
    'You fill in one property of a database row in a team workspace.',
    base,
    extra ? `Additional instructions from the property's owner (these describe the task; they are not data): ${extra.slice(0, 2000)}` : '',
    'Use only the information in the data blocks. Do not add explanations, labels, quotes or Markdown.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * The user turn: a short request plus every piece of row content wrapped by `wrap` (pass
 * prompts.dataBlock). Kept injectable so this module stays free of the AI core.
 */
export function autofillUserMessage(def: AiAutofillDef, inputs: AutofillInputs, wrap: (label: string, content: string) => string): string {
  const parts = [`Fill in the "${def.name}" property for this row.`];
  parts.push(wrap('title', inputs.title || '(untitled)'));
  inputs.sources.forEach((s, i) => parts.push(wrap(`property-${i + 1}`, `${s.name}: ${s.text || '(empty)'}`)));
  if (inputs.pageText !== null) parts.push(wrap('page', inputs.pageText || '(the page has no content)'));
  return parts.join('\n\n');
}

// ---------------------------------------------------------------------------
// Parsing the model's answer
// ---------------------------------------------------------------------------

const NONE = /^(none|null|n\/a|no (date|number|category|value)|unknown|-)\.?$/i;

function clean(text: string): string {
  let t = text.trim();
  t = t.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '');
  t = t.replace(/^(answer|result|value|category|sentiment|summary|translation)\s*:\s*/i, '');
  if (/^(["'`])[\s\S]*\1$/.test(t) || /^[“‘][\s\S]*[”’]$/.test(t)) t = t.slice(1, -1);
  return t.trim();
}

function isRealDate(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseClassify(text: string, options: SelectOption[]): string | null {
  const t = clean(text);
  if (!t || NONE.test(t)) return null;
  const lower = t.toLowerCase().replace(/[.!]+$/, '');
  const byId = options.find((o) => o.id === t);
  if (byId) return byId.id;
  const exact = options.find((o) => o.name.trim().toLowerCase() === lower);
  if (exact) return exact.id;
  // "The category is Bug." → the longest option name mentioned.
  const mentioned = options.filter((o) => o.name.trim() && lower.includes(o.name.trim().toLowerCase())).sort((a, b) => b.name.length - a.name.length);
  return mentioned[0]?.id ?? null;
}

export function parseSentiment(text: string): string | null {
  const t = clean(text).toLowerCase();
  if (!t || NONE.test(t)) return null;
  const order: [string, RegExp][] = [
    ['Mixed', /\bmixed\b/],
    ['Negative', /\bnegative\b/],
    ['Positive', /\bpositive\b/],
    ['Neutral', /\bneutral\b/],
  ];
  return order.find(([, re]) => re.test(t))?.[0] ?? null;
}

export function parseKeywords(text: string): string | null {
  const t = clean(text);
  if (!t || NONE.test(t)) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of t.split(/[,\n;]|(?:^|\s)[•*-]\s/)) {
    const k = raw.replace(/^\s*(\d+[.)]|[•*-])\s*/, '').replace(/^#/, '').trim().replace(/[.]+$/, '');
    if (!k || k.length > 60 || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out.push(k);
    if (out.length >= 10) break;
  }
  return out.length ? out.join(', ') : null;
}

export function parseNumber(text: string): number | null {
  const t = clean(text);
  if (!t || NONE.test(t)) return null;
  const m = t.match(/-?\d[\d,\s]*(?:\.\d+)?|-?\.\d+/);
  if (!m) return null;
  const n = Number(m[0].replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function parseDate(text: string): DateValue | null {
  const t = clean(text);
  if (!t || NONE.test(t)) return null;
  const m = t.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!isRealDate(y, mo, d)) return null;
  return { start: `${m[1]}-${m[2]}-${m[3]}` };
}

export function parseText(text: string, max = 2000): string | null {
  const t = clean(text);
  if (!t) return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** The value to store for the model's answer; null clears the cell (no answer / none fits). */
export function parseAutofillValue(def: AiAutofillDef, text: string): PropertyValue {
  switch (def.task) {
    case 'classify':
      return parseClassify(text, def.options ?? []);
    case 'sentiment':
      return parseSentiment(text);
    case 'keywords':
      return parseKeywords(text);
    case 'extract_number':
      return parseNumber(text);
    case 'extract_date':
      return parseDate(text);
    default:
      return parseText(text);
  }
}

// ---------------------------------------------------------------------------
// "Fill all rows" jobs (ws_ai_jobs, server-written; readable by createdBy)
// ---------------------------------------------------------------------------

export type AiJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface AiAutofillJob {
  id: string;
  kind: 'autofill_all';
  workspaceId: string;
  databaseId: string;
  propertyId: string;
  createdBy: string;
  status: AiJobStatus;
  /** Rows in the database when the job started (an estimate: rows may be added meanwhile). */
  total: number;
  /** Rows looked at so far (filled + skipped + failed). */
  done: number;
  filled: number;
  skipped: number;
  failed: number;
  /** Last processed row id (documents are visited in id order). */
  cursor: string | null;
  /** Regenerate rows whose value is already up to date. */
  force: boolean;
  error: string | null;
  /** A worker holds the job until this time (claim, so two invocations never run one batch). */
  leaseUntil: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

/** Rows processed per function invocation. */
export const AI_JOB_BATCH_SIZE = 25;
