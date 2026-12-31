'use client';

/**
 * Formula editor modal (notionprd.md §9.1 "Editor UX"): syntax highlighting (a highlighted
 * layer under a transparent textarea), autocomplete for functions and properties, inline
 * docs, a live preview for a row of the database, error underlines from the type checker
 * and clear circular-reference errors. Opened from "+ Add property → Formula" and from a
 * formula property's header menu ("Edit formula") through `openFormulaEditor`; one
 * `<FormulaEditorHost />` (rendered by every DatabaseView, first one wins) shows it.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { AlertTriangle, Sigma } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { AiFormulaPrompt } from '@/components/workspace/ai/AiFormulaPrompt';
import { updateDatabase, updateView, useDatabase } from '@/lib/workspace/client/hooks';
import { useFormulaStore } from '@/lib/workspace/client/formulaStore';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import {
  FORMULA_FUNCTIONS,
  compileFormula,
  detectCycles,
  evaluateRow,
  tokenize,
  typeToString,
  type FormulaFunctionInfo,
  type FormulaResult,
  type Token,
} from '@/lib/workspace/shared/formula';
import { makeProperty, PROPERTY_TYPE_LABEL } from '@/lib/workspace/shared/properties';
import { makeContext } from '@/lib/workspace/shared/query';
import type { Database, DatabaseView, PropertyDef } from '@/lib/workspace/shared/types';
import { FormulaValueContent } from './FormulaCell';

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

interface EditorRequest {
  databaseId: string;
  /** Existing formula property; null for a new one (created on save). */
  propertyId: string | null;
  /** View that gets a new property added to its visible properties. */
  view?: Pick<DatabaseView, 'id' | 'visibleProperties'> | null;
  /** Row to preview (defaults to the first row). */
  rowId?: string | null;
}

interface EditorStore {
  request: EditorRequest | null;
  hostId: string | null;
  open: (r: EditorRequest) => void;
  close: () => void;
  claim: (id: string) => void;
  release: (id: string) => void;
}

const useEditorStore = create<EditorStore>((set) => ({
  request: null,
  hostId: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
  claim: (id) => set((s) => (s.hostId ? s : { hostId: id })),
  release: (id) => set((s) => (s.hostId === id ? { hostId: null } : s)),
}));

export function openFormulaEditor(request: EditorRequest) {
  useEditorStore.getState().open(request);
}

/** Renders the formula editor when one is requested. Safe to mount more than once. */
export function FormulaEditorHost() {
  const id = useId();
  const hostId = useEditorStore((s) => s.hostId);
  const request = useEditorStore((s) => s.request);
  const claim = useEditorStore((s) => s.claim);
  const release = useEditorStore((s) => s.release);
  useEffect(() => {
    if (!hostId) claim(id);
  }, [hostId, claim, id]);
  useEffect(() => () => release(id), [release, id]);
  if (hostId !== id || !request) return null;
  return <EditorLoader key={`${request.databaseId}:${request.propertyId ?? 'new'}`} request={request} />;
}

function EditorLoader({ request }: { request: EditorRequest }) {
  const db = useDatabase(request.databaseId);
  const close = useEditorStore((s) => s.close);
  if (!db.data) return null;
  const prop = request.propertyId ? db.data.properties[request.propertyId] : null;
  if (request.propertyId && prop?.type !== 'formula') return null;
  return <FormulaEditor database={db.data} prop={prop as (PropertyDef & { type: 'formula' }) | null} request={request} onClose={close} />;
}

// ---------------------------------------------------------------------------
// Highlighting
// ---------------------------------------------------------------------------

type CharClass = 'plain' | 'number' | 'string' | 'keyword' | 'fn' | 'prop' | 'punct';

const CLASS_STYLE: Record<CharClass, string> = {
  plain: 'text-fg',
  number: 'text-amber-300',
  string: 'text-emerald-300',
  keyword: 'text-violet-300',
  fn: 'text-blue-300',
  prop: 'text-sky-300 font-medium',
  punct: 'text-fg-muted',
};

const FN_NAMES = new Set(FORMULA_FUNCTIONS.map((f) => f.name.toLowerCase()));
const IDENT_RE = new RegExp('^[\\p{L}_][\\p{L}\\p{N}_]*$', 'u');

function classify(tokens: Token[], i: number, propNames: Set<string>): CharClass {
  const t = tokens[i];
  switch (t.kind) {
    case 'number':
      return 'number';
    case 'keyword':
      return 'keyword';
    case 'punct':
      return 'punct';
    case 'string': {
      const prev = tokens[i - 1];
      const prev2 = tokens[i - 2];
      return prev?.value === '(' && prev2?.kind === 'ident' && prev2.value === 'prop' ? 'prop' : 'string';
    }
    case 'ident': {
      const next = tokens[i + 1];
      const prev = tokens[i - 1];
      if (next?.value === '(' || prev?.value === '.') return 'fn';
      return propNames.has(t.value) ? 'prop' : 'plain';
    }
    default:
      return 'plain';
  }
}

interface Segment {
  text: string;
  cls: CharClass;
  error: boolean;
}

function highlight(source: string, errors: { start: number; end: number }[], propNames: Set<string>): Segment[] {
  const n = source.length;
  const classes: CharClass[] = new Array(n).fill('plain');
  const { tokens } = tokenize(source);
  tokens.forEach((t, i) => {
    if (t.kind === 'eof') return;
    const cls = classify(tokens, i, propNames);
    for (let k = t.start; k < Math.min(t.end, n); k++) classes[k] = cls;
  });
  const err: boolean[] = new Array(n).fill(false);
  for (const e of errors) for (let k = Math.max(0, e.start); k < Math.min(n, Math.max(e.end, e.start + 1)); k++) err[k] = true;
  const out: Segment[] = [];
  for (let k = 0; k < n; k++) {
    const last = out[out.length - 1];
    if (last && last.cls === classes[k] && last.error === err[k]) last.text += source[k];
    else out.push({ text: source[k], cls: classes[k], error: err[k] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Autocomplete
// ---------------------------------------------------------------------------

type Suggestion =
  | { kind: 'fn'; key: string; label: string; fn: FormulaFunctionInfo }
  | { kind: 'prop'; key: string; label: string; prop: PropertyDef }
  | { kind: 'builtin'; key: string; label: string; doc: { signature: string; description: string; example: string } };

const BUILTINS: { name: string; signature: string; description: string; example: string }[] = [
  { name: 'prop', signature: 'prop("Property name")', description: 'The value of a property of this row. Names with spaces or symbols need prop(); simple names can be written bare.', example: 'prop("Due date")' },
  { name: 'let', signature: 'let(name, value, expression)', description: 'Names a value so the expression can use it.', example: 'let(total, Price * Qty, total * 1.075)' },
  { name: 'lets', signature: 'lets(a, 1, b, 2, …, expression)', description: 'Like let, with several names (each can use the ones before it).', example: 'lets(a, 2, b, a + 1, a * b)' },
];

interface CompletionContext {
  mode: 'fn' | 'prop-string' | 'ident';
  /** Replace [from, to) with the accepted text. */
  from: number;
  to: number;
  prefix: string;
  quote?: string;
}

function completionAt(text: string, cursor: number): CompletionContext | null {
  const before = text.slice(0, cursor);
  const str = /prop\(\s*(["'])([^"']*)$/.exec(before);
  if (str) return { mode: 'prop-string', from: cursor - str[2].length, to: cursor, prefix: str[2], quote: str[1] };
  const id = new RegExp('[\\p{L}_][\\p{L}\\p{N}_]*$', 'u').exec(before);
  if (!id) return null;
  const start = cursor - id[0].length;
  const prevChar = before[start - 1];
  if (prevChar && /[0-9"']/.test(prevChar)) return null;
  // Inside a string literal? (odd number of unescaped quotes before the word)
  const quotes = (before.slice(0, start).match(/(?<!\\)["']/g) || []).length;
  if (quotes % 2 === 1) return null;
  let to = cursor;
  while (to < text.length && new RegExp('[\\p{L}\\p{N}_]', 'u').test(text[to])) to++;
  return { mode: prevChar === '.' ? 'fn' : 'ident', from: start, to, prefix: id[0] };
}

function suggestionsFor(c: CompletionContext | null, props: PropertyDef[], showAll: boolean): Suggestion[] {
  const fnItems = (p: string): Suggestion[] =>
    FORMULA_FUNCTIONS.filter((f) => f.name.toLowerCase().startsWith(p)).map((f) => ({ kind: 'fn', key: `fn:${f.name}`, label: f.name, fn: f }));
  const propItems = (p: string): Suggestion[] =>
    props.filter((x) => x.name.toLowerCase().includes(p)).map((x) => ({ kind: 'prop', key: `prop:${x.id}`, label: x.name, prop: x }));
  if (!c) {
    if (!showAll) return [];
    return [...propItems(''), ...BUILTINS.map((b): Suggestion => ({ kind: 'builtin', key: `b:${b.name}`, label: b.name, doc: b })), ...fnItems('')];
  }
  const p = c.prefix.toLowerCase();
  if (c.mode === 'prop-string') return propItems(p);
  if (c.mode === 'fn') return fnItems(p);
  const builtins = BUILTINS.filter((b) => b.name.startsWith(p)).map((b): Suggestion => ({ kind: 'builtin', key: `b:${b.name}`, label: b.name, doc: b }));
  return [...propItems(p), ...builtins, ...fnItems(p)].slice(0, 60);
}

/** Function whose argument list (or name) the cursor is in. */
function functionAtCursor(text: string, cursor: number): string | null {
  const { tokens } = tokenize(text);
  const stack: (string | null)[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === 'eof' || t.start >= cursor) {
      if (t.kind === 'ident' && t.start <= cursor && cursor <= t.end && tokens[i + 1]?.value === '(') return t.value;
      break;
    }
    if (t.kind === 'ident' && cursor <= t.end && tokens[i + 1]?.value === '(') return t.value;
    if (t.value === '(' && t.kind === 'punct') stack.push(tokens[i - 1]?.kind === 'ident' ? tokens[i - 1].value : null);
    else if (t.value === ')' && t.kind === 'punct') stack.pop();
  }
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i];
  return null;
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

const EDITOR_TEXT = 'font-mono text-[13px] leading-[20px] whitespace-pre-wrap break-words';

export function FormulaEditor({
  database,
  prop,
  request,
  onClose,
}: {
  database: Database;
  prop: (PropertyDef & { type: 'formula' }) | null;
  request: EditorRequest;
  onClose: () => void;
}) {
  const [draftId] = useState(() => prop?.id ?? makeProperty('formula').id);
  const [name, setName] = useState(() => {
    if (prop) return prop.name;
    const taken = new Set(Object.values(database.properties).map((p) => p.name));
    let n = 'Formula';
    for (let i = 2; taken.has(n); i++) n = `Formula ${i}`;
    return n;
  });
  const [expression, setExpression] = useState(prop?.expression ?? '');
  const [cursor, setCursor] = useState(expression.length);
  const [selected, setSelected] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [hovered, setHovered] = useState<Suggestion | null>(null);
  const [saving, setSaving] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const layerRef = useRef<HTMLPreElement>(null);

  const timezone = useWorkspaceStore((s) => s.workspace?.settings?.timezone);
  const members = useWorkspaceStore((s) => s.members);
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const rows = useFormulaStore((s) => s.rowsByDatabase[database.id]);
  const rowTitles = useMemo(() => new Map((rows ?? []).map((r) => [r.id, r.title || 'Untitled'] as const)), [rows]);
  const [rowId, setRowId] = useState<string | null>(request.rowId ?? null);
  const previewRow = (rows ?? []).find((r) => r.id === rowId) ?? rows?.[0] ?? null;

  const otherProps = useMemo(
    () =>
      database.propertyOrder
        .map((id) => database.properties[id])
        .filter((p): p is PropertyDef => !!p && p.id !== draftId && p.type !== 'button'),
    [database, draftId]
  );
  const propNames = useMemo(() => new Set(otherProps.map((p) => p.name)), [otherProps]);

  // Schema with the draft in place: what the checker, cycle detection and preview see.
  const schema = useMemo(
    () => ({ ...database.properties, [draftId]: { ...(prop ?? { id: draftId }), id: draftId, name: name.trim() || 'Formula', type: 'formula', expression } as PropertyDef }),
    [database.properties, draftId, prop, name, expression]
  );
  const compiled = useMemo(() => compileFormula(expression, schema, draftId), [expression, schema, draftId]);
  const cycle = useMemo(() => detectCycles(schema).find((c) => c.includes(draftId)) ?? null, [schema, draftId]);
  const ctx = useMemo(
    () => makeContext({ currentUserId: uid, timezone: timezone || undefined, userName: (id: string) => members.find((m) => m.uid === id)?.displayName || id, pageTitle: (id: string) => rowTitles.get(id) }),
    [uid, timezone, members, rowTitles]
  );
  const preview: FormulaResult | null = useMemo(() => {
    if (!previewRow || !expression.trim() || compiled.errors.length) return null;
    return evaluateRow(previewRow, schema, ctx)[draftId] ?? null;
  }, [previewRow, expression, compiled.errors.length, schema, ctx, draftId]);

  const errorRanges = useMemo(() => {
    const list = compiled.errors.map((e) => ({ start: e.start, end: e.end }));
    if (preview && !preview.ok && preview.start !== undefined) list.push({ start: preview.start, end: preview.end ?? preview.start + 1 });
    return list;
  }, [compiled.errors, preview]);
  const segments = useMemo(() => highlight(expression, errorRanges, propNames), [expression, errorRanges, propNames]);

  const completion = useMemo(() => completionAt(expression, cursor), [expression, cursor]);
  const suggestions = useMemo(() => (dismissed ? [] : suggestionsFor(completion, otherProps, showAll)), [completion, otherProps, showAll, dismissed]);
  const browse = useMemo(() => suggestionsFor(null, otherProps, true), [otherProps]);
  const active = suggestions.length ? suggestions[Math.min(selected, suggestions.length - 1)] : null;
  const cursorFn = useMemo(() => functionAtCursor(expression, cursor), [expression, cursor]);
  const docItem: Suggestion | null =
    hovered ??
    active ??
    (cursorFn
      ? (() => {
          const fn = FORMULA_FUNCTIONS.find((f) => f.name.toLowerCase() === cursorFn.toLowerCase());
          if (fn) return { kind: 'fn', key: `fn:${fn.name}`, label: fn.name, fn } as Suggestion;
          const b = BUILTINS.find((x) => x.name === cursorFn);
          return b ? ({ kind: 'builtin', key: `b:${b.name}`, label: b.name, doc: b } as Suggestion) : null;
        })()
      : null);

  useEffect(() => setSelected(0), [completion?.prefix, completion?.mode]);
  useEffect(() => {
    textRef.current?.focus();
    const end = textRef.current?.value.length ?? 0;
    textRef.current?.setSelectionRange(end, end);
  }, []);

  const syncScroll = () => {
    if (layerRef.current && textRef.current) layerRef.current.scrollTop = textRef.current.scrollTop;
  };

  const replaceRange = (from: number, to: number, text: string, caretOffset = text.length) => {
    const next = expression.slice(0, from) + text + expression.slice(to);
    setExpression(next);
    const caret = from + caretOffset;
    setCursor(caret);
    setShowAll(false);
    requestAnimationFrame(() => {
      textRef.current?.focus();
      textRef.current?.setSelectionRange(caret, caret);
    });
  };

  const accept = (s: Suggestion, c: CompletionContext | null = completion) => {
    const from = c?.from ?? cursor;
    const to = c?.to ?? cursor;
    if (s.kind === 'prop') {
      if (c?.mode === 'prop-string') {
        const q = c.quote ?? '"';
        const after = expression.slice(to);
        const escaped = s.prop.name.replace(/["'\\]/g, '\\$&');
        if (after.startsWith(`${q})`)) replaceRange(from, to, escaped, escaped.length + 2);
        else if (after.startsWith(q)) replaceRange(from, to, escaped, escaped.length + 1);
        else replaceRange(from, to, `${escaped}${q})`);
        return;
      }
      const bare = IDENT_RE.test(s.prop.name) && !FN_NAMES.has(s.prop.name.toLowerCase()) && !['true', 'false', 'and', 'or', 'not', 'current', 'index'].includes(s.prop.name);
      replaceRange(from, to, bare ? s.prop.name : `prop(${JSON.stringify(s.prop.name)})`);
      return;
    }
    const fnName = s.kind === 'fn' ? s.fn.name : s.label;
    const hasParen = expression[to] === '(';
    replaceRange(from, to, hasParen ? fnName : `${fnName}()`, fnName.length + 1);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void save();
      return;
    }
    if (e.ctrlKey && e.key === ' ') {
      e.preventDefault();
      setShowAll(true);
      setDismissed(false);
      return;
    }
    if (!suggestions.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected((i) => (i + (e.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
    } else if ((e.key === 'Enter' || e.key === 'Tab') && active) {
      e.preventDefault();
      accept(active);
    } else if (e.key === 'Escape') {
      // Close the list, not the modal.
      e.preventDefault();
      e.stopPropagation();
      setDismissed(true);
      setShowAll(false);
    }
  };

  const problem = cycle
    ? `Circular reference: ${cycle.map((id) => (id === draftId ? name.trim() || 'Formula' : database.properties[id]?.name ?? id)).join(' → ')}`
    : null;
  const firstError = compiled.errors[0]?.message ?? null;
  const canSave = !saving && !!name.trim() && !problem && compiled.errors.length === 0;

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      const base: PropertyDef & { type: 'formula' } = prop ? { ...prop } : { id: draftId, name: '', type: 'formula', expression: '' };
      const next: PropertyDef & { type: 'formula' } = { ...base, name: name.trim().slice(0, 100), expression };
      delete next.compiled;
      if (expression.trim() && compiled.resultType) next.resultType = compiled.resultType;
      else delete next.resultType;
      const properties = { ...database.properties, [draftId]: next };
      const propertyOrder = database.propertyOrder.includes(draftId) ? database.propertyOrder : [...database.propertyOrder, draftId];
      await updateDatabase(database.id, { properties, propertyOrder });
      if (!prop && request.view && !request.view.visibleProperties.includes(draftId)) {
        await updateView(request.view.id, { visibleProperties: [...request.view.visibleProperties, draftId] }).catch(() => undefined);
      }
      onClose();
    } catch (err) {
      toast.error(err, 'Could not save the formula.');
    } finally {
      setSaving(false);
    }
  }

  const list = suggestions.length ? suggestions : browse;
  const listId = `${draftId}-formula-suggestions`;

  return (
    <Modal
      isOpen
      onClose={onClose}
      locked={saving}
      size="lg"
      title={prop ? 'Edit formula' : 'New formula property'}
      description={`Results use the workspace time zone (${ctx.timezone}).`}
      footer={
        <>
          <span className="mr-auto hidden text-[12px] text-fg-subtle sm:inline">
            <span className="kbd">Ctrl</span> <span className="kbd">Space</span> suggestions · <span className="kbd">⌘</span> <span className="kbd">Enter</span> save
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={!canSave}>
            {prop ? 'Save' : 'Add property'}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-fg-muted">Property name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} className="input h-8 text-[13px]" maxLength={100} aria-label="Property name" />
        </label>

        <div>
          <span className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-fg-muted">
            <Sigma className="h-3.5 w-3.5" /> Formula
          </span>
          <div className="relative rounded-lg border border-line-strong bg-surface-2 focus-within:border-accent">
            <pre ref={layerRef} aria-hidden className={`pointer-events-none absolute inset-0 m-0 overflow-hidden px-3 py-2 ${EDITOR_TEXT}`}>
              {segments.map((s, i) => (
                <span key={i} className={`${CLASS_STYLE[s.cls]} ${s.error ? 'underline decoration-rose-400 decoration-wavy underline-offset-4' : ''}`}>
                  {s.text}
                </span>
              ))}
              {'\n'}
            </pre>
            <textarea
              ref={textRef}
              value={expression}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              rows={5}
              placeholder='e.g. prop("Price") * prop("Qty")'
              aria-label="Formula"
              role="combobox"
              aria-expanded={suggestions.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={active ? `${listId}-${active.key}` : undefined}
              aria-invalid={compiled.errors.length > 0 || !!problem}
              onChange={(e) => {
                setExpression(e.target.value);
                setCursor(e.target.selectionStart ?? e.target.value.length);
                setDismissed(false);
              }}
              onSelect={(e) => setCursor((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
              onKeyDown={onKeyDown}
              onScroll={syncScroll}
              className={`relative block min-h-[104px] w-full resize-y bg-transparent px-3 py-2 text-transparent caret-fg outline-none placeholder:text-fg-subtle selection:bg-accent/30 ${EDITOR_TEXT}`}
            />
          </div>
          {problem ? (
            <div className="alert alert-error mt-2 flex items-start gap-2 text-[13px]" role="alert">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{problem}. A formula can’t depend on itself, directly or through other formulas and rollups.</span>
            </div>
          ) : firstError && expression.trim() ? (
            <p className="mt-1.5 flex items-start gap-1.5 text-[12px] text-rose-300" role="alert">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {firstError}
                {compiled.errors.length > 1 ? ` (+${compiled.errors.length - 1} more)` : ''}
              </span>
            </p>
          ) : null}
        </div>

        <AiFormulaPrompt databaseId={database.id} propertyId={prop?.id ?? null} onInsert={(expr) => replaceRange(0, expression.length, expr)} />

        <div className="grid gap-3 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
          <ul id={listId} role="listbox" aria-label={suggestions.length ? 'Suggestions' : 'Properties and functions'} className="max-h-56 overflow-y-auto rounded-lg border border-line bg-surface-2 p-1">
            {!suggestions.length && <li className="px-2 pb-1 pt-0.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Properties & functions</li>}
            {list.map((s) => {
              const isActive = suggestions.length > 0 && s.key === active?.key;
              return (
                <li
                  key={s.key}
                  id={`${listId}-${s.key}`}
                  role="option"
                  aria-selected={isActive}
                  onMouseEnter={() => setHovered(s)}
                  onMouseLeave={() => setHovered(null)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    accept(s, suggestions.length ? completion : null);
                  }}
                  className={`flex h-7 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] ${isActive ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-3'}`}
                >
                  <span className={`w-8 shrink-0 text-[10px] uppercase tracking-wide ${s.kind === 'prop' ? 'text-sky-300' : 'text-blue-300'}`}>{s.kind === 'prop' ? 'prop' : 'fn'}</span>
                  <span className="truncate">{s.label}</span>
                </li>
              );
            })}
            {suggestions.length === 0 && list.length === 0 && <li className="px-2 py-1 text-[12px] text-fg-subtle">Nothing matches.</li>}
          </ul>
          <div className="min-h-[120px] rounded-lg border border-line bg-surface-2 p-3 text-[13px]">
            {docItem ? <Docs item={docItem} /> : <p className="text-fg-subtle">Type to see suggestions. Pick a function or property to read about it.</p>}
          </div>
        </div>

        <div className="rounded-lg border border-line p-3">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-fg-muted">
              Preview{compiled.errors.length === 0 && expression.trim() ? ` · ${typeToString(compiled.type)}` : ''}
            </span>
            {rows && rows.length > 1 && (
              <select aria-label="Row to preview" value={previewRow?.id ?? ''} onChange={(e) => setRowId(e.target.value)} className="input h-7 max-w-[220px] text-[12px]">
                {rows.slice(0, 200).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title || 'Untitled'}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="flex min-h-7 items-center text-[13px]">
            {!previewRow ? (
              <span className="text-fg-subtle">Add a row to see a preview.</span>
            ) : !expression.trim() ? (
              <span className="text-fg-subtle">Write a formula to see its result for “{previewRow.title || 'Untitled'}”.</span>
            ) : compiled.errors.length || problem ? (
              <span className="text-fg-subtle">Fix the error to see a preview.</span>
            ) : preview && !preview.ok ? (
              <span className="text-rose-300">{preview.error}</span>
            ) : preview && preview.value !== null ? (
              <FormulaValueContent value={preview.value} ctx={ctx} wrap nested />
            ) : (
              <span className="text-fg-subtle">Empty</span>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function Docs({ item }: { item: Suggestion }) {
  if (item.kind === 'prop') {
    return (
      <div className="space-y-1.5">
        <p className="font-medium text-fg">{item.prop.name}</p>
        <p className="text-fg-muted">{PROPERTY_TYPE_LABEL[item.prop.type]} property of this database.</p>
        <code className="block rounded bg-surface-3 px-2 py-1 font-mono text-[12px] text-sky-300">prop({JSON.stringify(item.prop.name)})</code>
      </div>
    );
  }
  const doc = item.kind === 'fn' ? item.fn : item.doc;
  return (
    <div className="space-y-1.5">
      <code className="block font-mono text-[12px] text-blue-300">{doc.signature}</code>
      <p className="text-fg-muted">{doc.description}</p>
      {doc.example && (
        <p className="text-[12px] text-fg-subtle">
          Example: <code className="font-mono text-fg">{doc.example}</code>
        </p>
      )}
    </div>
  );
}
