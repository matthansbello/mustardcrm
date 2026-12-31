'use client';
/**
 * AI in the editor (notionprd.md §9.2.1) and "Generate a page from a prompt" (§9.2.4).
 * Lazily loaded by PageEditor only when AI is available on the page and the user can edit.
 *
 * Entry points: Space on an empty line, the "/ai" slash item, "Ask AI" in the selection
 * toolbar (openAiMenu in aiEditorBridge.tsx) and "Generate page with AI" on an empty page.
 * The answer streams into a floating suggestion (rendered from the model's Markdown, never
 * as HTML) that the user can accept (replace the selection / fill the line or page), insert
 * below, retry or discard. Nothing is written to the document until they choose.
 */
import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ShowSelectionExtension } from '@blocknote/core/extensions';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CornerDownLeft,
  FileText,
  Feather,
  HelpCircle,
  Languages,
  Lightbulb,
  ListChecks,
  Loader2,
  Maximize2,
  Minimize2,
  PenLine,
  RotateCcw,
  SendHorizontal,
  Smile,
  Sparkles,
  SpellCheck,
  Square,
  Wand2,
  X,
} from 'lucide-react';
import type { WorkspaceEditor } from '@/components/workspace/editor/schema';
import { ApiError } from '@/lib/workspace/client/api';
import { aiErrorMessage, streamAi } from '@/lib/workspace/client/aiApi';
import { refreshAiStatus } from '@/lib/workspace/client/aiStatus';
import { updatePage } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import {
  EDITOR_AI_LIMITS,
  EDITOR_AI_TONES,
  cleanEditorOutput,
  parseActionItems,
  splitPageTitle,
  type EditorAiAction,
  type EditorAiTone,
} from '@/lib/workspace/core/ai/editorPrompts';
import { TRANSLATE_LANGUAGES } from '@/lib/workspace/core/ai/prompts';
import { registerAiMenuHandler, type AiMenuMode } from './aiEditorBridge';

// ---------------------------------------------------------------------------
// Block helpers (loose shapes: the workspace schema's Block type is very wide)
// ---------------------------------------------------------------------------

interface LooseInline {
  type: string;
  text?: string;
  href?: string;
  styles?: Record<string, unknown>;
  content?: LooseInline[];
}
interface LooseBlock {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: LooseBlock[];
}

const LIST_TYPES = new Set(['bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem', 'paragraph']);

function inlineText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as LooseInline[]).map((c) => (c.type === 'text' ? (c.text ?? '') : c.type === 'link' ? inlineText(c.content) : '')).join('');
}

function isBlockEmpty(b: LooseBlock | undefined): boolean {
  if (!b) return true;
  return b.type === 'paragraph' && !inlineText(b.content).trim() && !(b.children?.length);
}

function findTopIndex(blocks: LooseBlock[], id: string): number {
  const contains = (b: LooseBlock): boolean => b.id === id || (b.children ?? []).some(contains);
  return blocks.findIndex(contains);
}

/** Drop blocks nested inside another block of the list (replaceBlocks needs siblings). */
function outermost(blocks: LooseBlock[]): LooseBlock[] {
  const nested = new Set<string>();
  const mark = (b: LooseBlock) => (b.children ?? []).forEach((c) => {
    if (c.id) nested.add(c.id);
    mark(c);
  });
  blocks.forEach(mark);
  return blocks.filter((b) => b.id && !nested.has(b.id));
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const clipEnd = (s: string, n: number) => (s.length > n ? s.slice(s.length - n) : s);

// ---------------------------------------------------------------------------
// Snapshot of where the AI was opened
// ---------------------------------------------------------------------------

interface Snapshot {
  mode: AiMenuMode;
  /** ProseMirror range of the selection (selection mode). */
  from: number;
  to: number;
  /** doc.textBetween(from, to) when opened, to detect edits before Accept. */
  rangeText: string;
  selection: string;
  context: string;
  document: string;
  /** Selected (outermost) blocks, or the cursor block. */
  blockIds: string[];
  docEmpty: boolean;
}

interface Run {
  action: EditorAiAction;
  label: string;
  tone?: EditorAiTone;
  language?: string;
  prompt?: string;
}

/** Actions whose result naturally replaces the selection. */
const REPLACING: EditorAiAction[] = ['improve', 'fix', 'shorter', 'longer', 'tone', 'simplify', 'translate', 'edit'];

const TONE_LABEL: Record<EditorAiTone, string> = {
  professional: 'Professional',
  casual: 'Casual',
  friendly: 'Friendly',
  confident: 'Confident',
  straightforward: 'Straightforward',
  persuasive: 'Persuasive',
  empathetic: 'Empathetic',
};

const PAGE_IDEAS = ['Meeting agenda for a weekly team sync', 'Project plan for launching a new product', 'Course outline for a product management bootcamp', 'Onboarding checklist for a new sales rep'];

type IconType = React.ComponentType<{ className?: string; strokeWidth?: number }>;
interface MenuEntry {
  id: string;
  label: string;
  icon: IconType;
  group: string;
  run?: Run;
  sub?: 'tone' | 'language';
  mode?: AiMenuMode;
}

function menuEntries(snap: Snapshot): MenuEntry[] {
  if (snap.mode === 'page') return [];
  if (snap.mode === 'selection') {
    const g1 = 'Edit selection';
    const g2 = 'Use selection';
    return [
      { id: 'improve', label: 'Improve writing', icon: Wand2, group: g1, run: { action: 'improve', label: 'Improve writing' } },
      { id: 'fix', label: 'Fix spelling & grammar', icon: SpellCheck, group: g1, run: { action: 'fix', label: 'Fix spelling & grammar' } },
      { id: 'shorter', label: 'Make shorter', icon: Minimize2, group: g1, run: { action: 'shorter', label: 'Make shorter' } },
      { id: 'longer', label: 'Make longer', icon: Maximize2, group: g1, run: { action: 'longer', label: 'Make longer' } },
      { id: 'simplify', label: 'Simplify language', icon: Feather, group: g1, run: { action: 'simplify', label: 'Simplify language' } },
      { id: 'tone', label: 'Change tone', icon: Smile, group: g1, sub: 'tone' },
      { id: 'translate', label: 'Translate', icon: Languages, group: g1, sub: 'language' },
      { id: 'summarize', label: 'Summarise', icon: FileText, group: g2, run: { action: 'summarize', label: 'Summarise' } },
      { id: 'action_items', label: 'Extract action items', icon: ListChecks, group: g2, run: { action: 'action_items', label: 'Extract action items' } },
      { id: 'explain', label: 'Explain', icon: HelpCircle, group: g2, run: { action: 'explain', label: 'Explain' } },
      { id: 'continue', label: 'Continue writing', icon: PenLine, group: g2, run: { action: 'continue', label: 'Continue writing' } },
      { id: 'brainstorm', label: 'Brainstorm ideas', icon: Lightbulb, group: g2, run: { action: 'brainstorm', label: 'Brainstorm ideas' } },
    ];
  }
  const hasText = !!snap.document.trim();
  const entries: MenuEntry[] = [];
  if (snap.docEmpty) entries.push({ id: 'page', label: 'Generate a page…', icon: Sparkles, group: 'Write', mode: 'page' });
  if (snap.context.trim()) entries.push({ id: 'continue', label: 'Continue writing', icon: PenLine, group: 'Write', run: { action: 'continue', label: 'Continue writing' } });
  entries.push({ id: 'brainstorm', label: 'Brainstorm ideas', icon: Lightbulb, group: 'Write', run: { action: 'brainstorm', label: 'Brainstorm ideas' } });
  if (hasText) {
    const g = 'From this page';
    entries.push(
      { id: 'summarize', label: 'Summarise this page', icon: FileText, group: g, run: { action: 'summarize', label: 'Summarise this page' } },
      { id: 'action_items', label: 'Extract action items', icon: ListChecks, group: g, run: { action: 'action_items', label: 'Extract action items' } },
      { id: 'explain', label: 'Explain this page', icon: HelpCircle, group: g, run: { action: 'explain', label: 'Explain this page' } },
      { id: 'translate', label: 'Translate this page', icon: Languages, group: g, sub: 'language' }
    );
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Positioning: a fixed panel under a block, kept in place while scrolling
// ---------------------------------------------------------------------------

function blockEl(editor: WorkspaceEditor, id: string | undefined): HTMLElement | null {
  if (!id) return null;
  return editor.domElement?.querySelector<HTMLElement>(`.bn-block[data-id="${CSS.escape(id)}"]`) ?? null;
}

function useFixedPosition(getRect: (() => DOMRect | null) | null, panel: React.RefObject<HTMLDivElement | null>, deps: unknown[]) {
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    if (!getRect) {
      setPos(null);
      return;
    }
    const place = () => {
      const r = getRect();
      if (!r) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(Math.max(r.width, 360), 640, vw - 16);
      const h = panel.current?.offsetHeight ?? 240;
      let top = r.bottom + 6;
      if (top + h > vh - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
      top = Math.max(8, Math.min(top, vh - Math.min(h, vh - 16) - 8));
      const left = Math.min(Math.max(8, r.left), vw - width - 8);
      setPos((p) => (p && p.top === top && p.left === left && p.width === width ? p : { top, left, width }));
    };
    place();
    const raf = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getRect, ...deps]);
  return pos;
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

export function AiEditorHost({ editor, pageId }: { editor: WorkspaceEditor; pageId: string }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [output, setOutput] = useState('');
  const [phase, setPhase] = useState<'menu' | 'streaming' | 'done' | 'error'>('menu');
  const [error, setError] = useState<string | null>(null);
  const [docEmpty, setDocEmpty] = useState(() => (editor.document as unknown as LooseBlock[]).every(isBlockEmpty));
  const abortRef = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const showSelection = useCallback(
    (on: boolean) => {
      try {
        editor.getExtension(ShowSelectionExtension)?.showSelection(on, 'ws-ai');
      } catch {
        // extension not registered: the selection just isn't highlighted
      }
    },
    [editor]
  );

  const close = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSnap(null);
    setRun(null);
    setOutput('');
    setError(null);
    setPhase('menu');
    showSelection(false);
  }, [showSelection]);

  // Track whether the page is empty (for the "Generate page with AI" hint).
  useEffect(() => {
    const update = () => setDocEmpty((editor.document as unknown as LooseBlock[]).every(isBlockEmpty));
    update();
    return editor.onChange(update);
  }, [editor]);

  const takeSnapshot = useCallback(
    (requested: AiMenuMode): Snapshot | null => {
      const state = editor.prosemirrorState;
      const sel = state.selection;
      const top = editor.document as unknown as LooseBlock[];
      const empty = top.every(isBlockEmpty);
      const mode: AiMenuMode = requested === 'selection' && sel.empty ? 'cursor' : requested;
      const document = empty ? '' : clip(editor.blocksToMarkdownLossy(editor.document), EDITOR_AI_LIMITS.document);
      const contextBefore = (id: string | undefined) => {
        if (!id) return '';
        const i = findTopIndex(top, id);
        if (i <= 0) return '';
        return clipEnd(editor.blocksToMarkdownLossy(top.slice(Math.max(0, i - 6), i) as never).trim(), EDITOR_AI_LIMITS.context);
      };

      if (mode === 'selection') {
        const blocks = outermost(((editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block]) as unknown as LooseBlock[]));
        let selection = '';
        try {
          selection = editor.blocksToMarkdownLossy(editor.getSelectionCutBlocks().blocks as never).trim();
        } catch {
          selection = '';
        }
        if (!selection) selection = editor.getSelectedText();
        return {
          mode,
          from: sel.from,
          to: sel.to,
          rangeText: state.doc.textBetween(sel.from, sel.to, '\n'),
          selection: clip(selection, EDITOR_AI_LIMITS.selection),
          context: contextBefore(blocks[0]?.id),
          document: '',
          blockIds: blocks.map((b) => b.id!).filter(Boolean),
          docEmpty: empty,
        };
      }
      const block = editor.getTextCursorPosition().block as unknown as LooseBlock;
      const id = mode === 'page' ? top[0]?.id : block.id;
      return {
        mode,
        from: sel.from,
        to: sel.to,
        rangeText: '',
        selection: '',
        context: mode === 'page' ? '' : contextBefore(block.id),
        document,
        blockIds: id ? [id] : [],
        docEmpty: empty,
      };
    },
    [editor]
  );

  const open = useCallback(
    (mode: AiMenuMode) => {
      if (!editor.isEditable) return;
      abortRef.current?.abort();
      const s = takeSnapshot(mode);
      if (!s) return;
      setSnap(s);
      setRun(null);
      setOutput('');
      setError(null);
      setPhase('menu');
      if (s.mode === 'selection') showSelection(true);
    },
    [editor, takeSnapshot, showSelection]
  );

  useEffect(() => registerAiMenuHandler(editor, open), [editor, open]);

  // Space on an empty line opens the menu (like Notion).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing) return;
      const dom = editor.domElement;
      if (!dom || !(e.target instanceof Node) || !dom.contains(e.target) || !editor.isEditable) return;
      if (!editor.prosemirrorState.selection.empty) return;
      const block = editor.getTextCursorPosition().block as unknown as LooseBlock;
      if (!isBlockEmpty(block)) return;
      e.preventDefault();
      e.stopPropagation();
      open('cursor');
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [editor, open]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // ---- Running an action ---------------------------------------------------

  const start = useCallback(
    async (r: Run, s: Snapshot) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setRun(r);
      setOutput('');
      setError(null);
      setPhase('streaming');
      const docActions: EditorAiAction[] = ['summarize', 'action_items', 'explain', 'translate', 'brainstorm'];
      const body = {
        pageId,
        action: r.action,
        tone: r.tone,
        language: r.language,
        prompt: r.prompt || undefined,
        selection: s.selection || undefined,
        context: s.context || undefined,
        document: !s.selection && (docActions.includes(r.action) || (r.action === 'continue' && !s.context)) ? s.document || undefined : undefined,
      };
      try {
        const res = await streamAi('/api/ws/ai/editor', body, { signal: ac.signal, onChunk: (_t, full) => setOutput(full) });
        if (abortRef.current !== ac) return;
        setOutput(res.text);
        setPhase(res.text.trim() ? 'done' : 'error');
        if (!res.text.trim()) setError('The AI returned nothing. Try again or rephrase.');
      } catch (err) {
        if (abortRef.current !== ac) return;
        if (ac.signal.aborted) {
          setPhase('done');
          return;
        }
        setError(aiErrorMessage(err));
        setPhase('error');
        if (err instanceof ApiError && ['ai_limit', 'ai_disabled', 'ai_unavailable', 'ai_forbidden', 'ai_teamspace_off', 'ai_excluded'].includes(err.code ?? '')) {
          void refreshAiStatus();
        }
      }
    },
    [pageId]
  );

  const stop = () => {
    const ac = abortRef.current;
    abortRef.current = null;
    ac?.abort();
    setPhase(output.trim() ? 'done' : 'menu');
  };

  // ---- Turning the answer into blocks -----------------------------------------

  const blocksFor = useCallback(
    (r: Run, s: Snapshot, text: string): LooseBlock[] => {
      const md = cleanEditorOutput(text);
      if (r.action === 'action_items') {
        const parsed = editor.tryParseMarkdownToBlocks(md) as unknown as LooseBlock[];
        const flat: LooseBlock[] = [];
        const walk = (bs: LooseBlock[]) =>
          bs.forEach((b) => {
            if (LIST_TYPES.has(b.type) && inlineText(b.content).trim()) flat.push({ type: 'checkListItem', props: { checked: false }, content: b.content });
            if (b.children?.length) walk(b.children);
          });
        walk(parsed);
        if (flat.length) return flat;
        return parseActionItems(md).map((t) => ({ type: 'checkListItem', props: { checked: false }, content: t }));
      }
      const body = s.mode === 'page' ? splitPageTitle(md).body : md;
      return (editor.tryParseMarkdownToBlocks(body) as unknown as LooseBlock[]).map(({ id: _id, ...b }) => b as LooseBlock);
    },
    [editor]
  );

  const existing = (ids: string[]) => ids.filter((id) => !!editor.getBlock(id));
  const lastTopId = () => {
    const top = editor.document as unknown as LooseBlock[];
    return top[top.length - 1]?.id;
  };

  const insertBelow = (blocks: LooseBlock[], afterId: string | undefined) => {
    const ref = afterId && editor.getBlock(afterId) ? afterId : lastTopId();
    if (!ref || !blocks.length) return;
    editor.insertBlocks(blocks as never, ref, 'after');
  };

  const accept = (kind: 'accept' | 'below') => {
    if (!snap || !run || !output.trim()) return;
    const blocks = blocksFor(run, snap, output);
    if (!blocks.length) {
      toast.error(null, 'Nothing to insert.');
      return;
    }
    const ids = existing(snap.blockIds);
    try {
      if (snap.mode === 'selection') {
        if (kind === 'below') {
          insertBelow(blocks, ids[ids.length - 1]);
        } else if (run.action === 'action_items') {
          if (ids.length) editor.replaceBlocks(ids, blocks as never);
          else insertBelow(blocks, undefined);
        } else {
          const doc = editor.prosemirrorState.doc;
          const intact = snap.to <= doc.content.size && doc.textBetween(snap.from, snap.to, '\n') === snap.rangeText;
          if (intact) {
            editor.focus();
            editor._tiptapEditor.commands.setTextSelection({ from: snap.from, to: snap.to });
            editor.pasteMarkdown(cleanEditorOutput(output));
          } else {
            insertBelow(blocks, ids[ids.length - 1]);
            toast.show('The selected text changed, so the suggestion was inserted below it.');
          }
        }
      } else if (snap.mode === 'cursor') {
        const id = ids[0];
        const block = id ? (editor.getBlock(id) as unknown as LooseBlock | undefined) : undefined;
        if (kind === 'accept' && id && isBlockEmpty(block)) editor.replaceBlocks([id], blocks as never);
        else insertBelow(blocks, id);
      } else {
        const top = editor.document as unknown as LooseBlock[];
        if (kind === 'accept' && top.every(isBlockEmpty)) editor.replaceBlocks(top.map((b) => b.id!), blocks as never);
        else insertBelow(blocks, lastTopId());
        const { title } = splitPageTitle(cleanEditorOutput(output));
        const page = useWorkspaceStore.getState().pages[pageId];
        if (title && page && !page.title.trim()) {
          useWorkspaceStore.getState().upsertPage({ ...page, title });
          void updatePage(pageId, { title }).catch(() => undefined);
        }
      }
      close();
    } catch (err) {
      toast.error(err, 'Could not insert the suggestion.');
    }
  };

  // ---- Positioning ---------------------------------------------------------

  const anchorId = snap ? snap.blockIds[snap.blockIds.length - 1] : undefined;
  const getRect = useMemo(() => {
    if (!snap) return null;
    return () => blockEl(editor, anchorId)?.getBoundingClientRect() ?? editor.domElement?.getBoundingClientRect() ?? null;
  }, [snap, anchorId, editor]);
  const pos = useFixedPosition(getRect, panelRef, [phase, output.length > 0]);

  // Close the menu on an outside click (a suggestion stays until accepted or discarded).
  useEffect(() => {
    if (!snap) return;
    const onDown = (e: MouseEvent) => {
      if (panelRef.current?.contains(e.target as Node)) return;
      if (phase === 'menu') close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        editor.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [snap, phase, close, editor]);

  // ---- Empty page hint -------------------------------------------------------

  const firstId = (editor.document as unknown as LooseBlock[])[0]?.id;
  const hintRect = useMemo(() => (docEmpty && !snap ? () => blockEl(editor, firstId)?.getBoundingClientRect() ?? null : null), [docEmpty, snap, editor, firstId]);
  const hintRef = useRef<HTMLDivElement>(null);
  const hintPos = useFixedPosition(hintRect, hintRef, []);

  if (typeof document === 'undefined') return null;

  return (
    <>
      {docEmpty && !snap && hintPos &&
        createPortal(
          <div ref={hintRef} style={{ top: hintPos.top, left: hintPos.left }} className="fixed z-30 flex items-center gap-2 text-[13px] text-fg-subtle">
            <button type="button" className="btn btn-ghost btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => open('page')}>
              <Sparkles className="h-3.5 w-3.5 text-accent" /> Generate page with AI
            </button>
            <span className="hidden sm:inline">
              or press <span className="kbd">Space</span> on an empty line
            </span>
          </div>,
          document.body
        )}
      {snap &&
        createPortal(
          <div
            ref={panelRef}
            data-ws-popover=""
            data-depth={1}
            role="dialog"
            aria-label="AI assistant"
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: phase === 'menu' && snap.mode !== 'page' ? Math.min(pos?.width ?? 360, 380) : pos?.width }}
            className="fixed z-[75] rounded-lg border border-line bg-surface-2 text-sm shadow-popover"
          >
            {phase === 'menu' ? (
              <AiMenu snap={snap} onRun={(r) => void start(r, snap)} onMode={(m) => open(m)} />
            ) : (
              <Suggestion
                snap={snap}
                run={run!}
                output={output}
                phase={phase}
                error={error}
                onStop={stop}
                onAccept={() => accept('accept')}
                onBelow={() => accept('below')}
                onRetry={() => run && void start(run, snap)}
                onDiscard={() => {
                  close();
                  editor.focus();
                }}
              />
            )}
          </div>,
          document.body
        )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

function AiMenu({ snap, onRun, onMode }: { snap: Snapshot; onRun: (r: Run) => void; onMode: (m: AiMenuMode) => void }) {
  const [prompt, setPrompt] = useState('');
  const [sub, setSub] = useState<'tone' | 'language' | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [snap.mode]);

  const entries = useMemo(() => menuEntries(snap), [snap]);
  const typed = prompt.trim();
  const visible: MenuEntry[] = useMemo(() => {
    if (sub === 'tone') return EDITOR_AI_TONES.map((t) => ({ id: t, label: TONE_LABEL[t], icon: Smile, group: 'Tone', run: { action: 'tone', tone: t, label: `Tone: ${TONE_LABEL[t]}` } }));
    if (sub === 'language') return TRANSLATE_LANGUAGES.map((l) => ({ id: l, label: l, icon: Languages, group: 'Translate to', run: { action: 'translate', language: l, label: `Translate to ${l}` } }));
    if (!typed) return entries;
    const q = typed.toLowerCase();
    return entries.filter((e) => e.label.toLowerCase().includes(q));
  }, [sub, entries, typed]);
  useEffect(() => setActive(0), [sub, typed]);

  const choose = (e: MenuEntry) => {
    if (e.sub) return setSub(e.sub);
    if (e.mode) return onMode(e.mode);
    if (e.run) onRun(e.run.action === 'brainstorm' && typed ? { ...e.run, prompt: typed } : e.run);
  };
  const submitPrompt = () => {
    if (!typed) return;
    if (snap.mode === 'page') onRun({ action: 'draft_page', label: 'Generate page', prompt: typed });
    else if (snap.mode === 'selection') onRun({ action: 'edit', label: 'Edit selection', prompt: typed });
    else onRun({ action: 'draft', label: 'Draft', prompt: typed });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, visible.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // A typed prompt wins unless it filtered the list down to an action.
      if (typed && (snap.mode === 'page' || !visible.length || sub)) submitPrompt();
      else if (visible[active]) choose(visible[active]);
      else submitPrompt();
    } else if (e.key === 'Backspace' && !prompt && sub) {
      setSub(null);
    }
  };

  const placeholder =
    snap.mode === 'page' ? 'Describe the page you want, e.g. a project plan…' : snap.mode === 'selection' ? 'Ask AI to edit the selection…' : 'Ask AI to write anything…';

  let lastGroup = '';
  return (
    <div onKeyDown={onKeyDown}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Sparkles className="h-4 w-4 shrink-0 text-accent" />
        <input
          ref={inputRef}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
          placeholder={placeholder}
          value={prompt}
          maxLength={EDITOR_AI_LIMITS.prompt}
          aria-label={placeholder}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Send" disabled={!typed} onClick={submitPrompt}>
          <SendHorizontal className="h-3.5 w-3.5" />
        </button>
      </div>
      <div role="menu" className="max-h-[min(50vh,360px)] overflow-y-auto p-1">
        {snap.mode === 'page' && (
          <>
            <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">Ideas</p>
            {PAGE_IDEAS.map((idea) => (
              <button
                key={idea}
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-fg-muted hover:bg-surface-3 hover:text-fg"
                onClick={() => onRun({ action: 'draft_page', label: 'Generate page', prompt: idea })}
              >
                <FileText className="h-4 w-4 shrink-0" strokeWidth={1.75} /> {idea}
              </button>
            ))}
          </>
        )}
        {sub && (
          <button type="button" className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-fg-subtle hover:bg-surface-3" onClick={() => setSub(null)}>
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
        )}
        {visible.map((e, i) => {
          const header = e.group !== lastGroup ? e.group : null;
          lastGroup = e.group;
          const Icon = e.icon;
          return (
            <React.Fragment key={e.id}>
              {header && <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">{header}</p>}
              <button
                type="button"
                role="menuitem"
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(e)}
                className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] ${i === active ? 'bg-surface-3 text-fg' : 'text-fg-muted'}`}
              >
                <Icon className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate">{e.label}</span>
                {e.sub && <ChevronRight className="h-3.5 w-3.5 text-fg-subtle" />}
              </button>
            </React.Fragment>
          );
        })}
        {!visible.length && typed && snap.mode !== 'page' && (
          <button type="button" className="flex h-8 w-full items-center gap-2 rounded-md bg-surface-3 px-2 text-left text-[13px] text-fg" onClick={submitPrompt}>
            <CornerDownLeft className="h-4 w-4 text-accent" /> {snap.mode === 'selection' ? 'Edit with this instruction' : 'Write this'}
          </button>
        )}
      </div>
      <p className="border-t border-line px-3 py-1.5 text-[11px] text-fg-subtle">AI can make mistakes. Check the result before you keep it.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Suggestion
// ---------------------------------------------------------------------------

function Suggestion(props: {
  snap: Snapshot;
  run: Run;
  output: string;
  phase: 'streaming' | 'done' | 'error';
  error: string | null;
  onStop: () => void;
  onAccept: () => void;
  onBelow: () => void;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const { snap, run, output, phase, error } = props;
  const deferred = useDeferredValue(output);
  const streaming = phase === 'streaming';
  const replacing = snap.mode === 'selection' && REPLACING.includes(run.action);
  const acceptLabel = snap.mode === 'selection' ? 'Replace selection' : snap.mode === 'page' ? 'Accept' : 'Accept';
  const primaryIsAccept = snap.mode !== 'selection' || replacing;
  const ready = phase === 'done' && !!output.trim();
  const acceptRef = useRef<HTMLButtonElement>(null);
  const belowRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ready) (primaryIsAccept ? acceptRef : belowRef).current?.focus();
  }, [ready, primaryIsAccept]);

  return (
    <div>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[12px] text-fg-subtle">
        <Sparkles className="h-3.5 w-3.5 text-accent" />
        <span className="min-w-0 flex-1 truncate">
          {run.label}
          {run.prompt ? ` · “${run.prompt.slice(0, 80)}”` : ''}
        </span>
        {streaming && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={props.onStop}>
            <Square className="h-3 w-3" /> Stop
          </button>
        )}
      </div>
      <div className="max-h-[min(50vh,420px)] overflow-y-auto px-4 py-3" aria-live="polite">
        {deferred.trim() ? (
          <MarkdownPreview markdown={deferred} actionItems={run.action === 'action_items'} stripTitle={false} />
        ) : streaming ? (
          <div className="flex items-center gap-2 text-[13px] text-fg-subtle">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Writing…
          </div>
        ) : null}
        {error && <div className="alert alert-error mt-2 text-[13px]">{error}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-line px-3 py-2">
        {snap.mode !== 'page' || ready ? (
          <>
            <button ref={acceptRef} type="button" className={`btn btn-sm ${primaryIsAccept ? 'btn-primary' : 'btn-secondary'}`} disabled={!ready} onClick={props.onAccept}>
              <Check className="h-3.5 w-3.5" /> {acceptLabel}
            </button>
            {snap.mode !== 'page' && (
              <button ref={belowRef} type="button" className={`btn btn-sm ${primaryIsAccept ? 'btn-secondary' : 'btn-primary'}`} disabled={!ready} onClick={props.onBelow}>
                <CornerDownLeft className="h-3.5 w-3.5" /> Insert below
              </button>
            )}
          </>
        ) : null}
        <button type="button" className="btn btn-ghost btn-sm" disabled={streaming} onClick={props.onRetry}>
          <RotateCcw className="h-3.5 w-3.5" /> Retry
        </button>
        <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={props.onDiscard}>
          <X className="h-3.5 w-3.5" /> Discard
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Markdown preview: a small React renderer (no HTML injection) for the common block types
// ---------------------------------------------------------------------------

function MarkdownPreview({ markdown, actionItems }: { markdown: string; actionItems: boolean; stripTitle: boolean }) {
  const editorBlocks = useParsedBlocks(markdown);
  if (actionItems) {
    const items = parseActionItems(markdown);
    return (
      <ul className="space-y-1">
        {items.map((t, i) => (
          <li key={i} className="flex items-start gap-2 text-[14px] text-fg">
            <span className="mt-1 h-3.5 w-3.5 shrink-0 rounded border border-line-strong" aria-hidden /> <span>{t}</span>
          </li>
        ))}
      </ul>
    );
  }
  return <div className="ws-ai-preview space-y-1.5 text-[14px] leading-relaxed text-fg">{renderBlocks(editorBlocks)}</div>;
}

/** Parse with the active editor's Markdown parser when possible (same result as Accept). */
const ParserContext = React.createContext<((md: string) => LooseBlock[]) | null>(null);
function useParsedBlocks(markdown: string): LooseBlock[] {
  const parse = React.useContext(ParserContext);
  return useMemo(() => (parse ? parse(cleanEditorOutput(markdown)) : fallbackParse(cleanEditorOutput(markdown))), [parse, markdown]);
}

/** Minimal line-based parser used when no editor parser is provided. */
function fallbackParse(md: string): LooseBlock[] {
  return md.split(/\n{2,}/).map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p, styles: {} }] }));
}

function renderInline(content: unknown): React.ReactNode {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  return (content as LooseInline[]).map((c, i) => {
    if (c.type === 'link') return <span key={i} className="text-accent underline underline-offset-2">{renderInline(c.content)}</span>;
    if (c.type !== 'text') return null;
    const s = c.styles ?? {};
    let node: React.ReactNode = c.text;
    if (s.code) node = <code className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[12.5px]">{node}</code>;
    if (s.bold) node = <strong className="font-semibold">{node}</strong>;
    if (s.italic) node = <em>{node}</em>;
    if (s.strike) node = <s>{node}</s>;
    if (s.underline) node = <u>{node}</u>;
    return <React.Fragment key={i}>{node}</React.Fragment>;
  });
}

function tableRows(content: unknown): unknown[][] {
  const rows = (content as { rows?: { cells?: unknown[] }[] } | undefined)?.rows ?? [];
  return rows.map((r) => (r.cells ?? []).map((c) => (c && typeof c === 'object' && !Array.isArray(c) && 'content' in c ? (c as { content: unknown }).content : c)));
}

function renderBlocks(blocks: LooseBlock[], depth = 0): React.ReactNode {
  let n = 0;
  return blocks.map((b, i) => {
    n = b.type === 'numberedListItem' ? n + 1 : 0;
    const children = b.children?.length ? <div className="pl-5">{renderBlocks(b.children, depth + 1)}</div> : null;
    const key = `${depth}-${i}`;
    switch (b.type) {
      case 'heading': {
        const level = Number(b.props?.level) || 1;
        const cls = level === 1 ? 'text-[20px] font-bold' : level === 2 ? 'text-[17px] font-semibold' : 'text-[15px] font-semibold';
        return <div key={key} className={`${cls} pt-1 text-fg`}>{renderInline(b.content)}{children}</div>;
      }
      case 'bulletListItem':
        return <div key={key} className="flex gap-2"><span className="text-fg-subtle">•</span><div className="min-w-0 flex-1">{renderInline(b.content)}{children}</div></div>;
      case 'numberedListItem':
        return <div key={key} className="flex gap-2"><span className="text-fg-subtle tabular-nums">{n}.</span><div className="min-w-0 flex-1">{renderInline(b.content)}{children}</div></div>;
      case 'checkListItem':
        return <div key={key} className="flex items-start gap-2"><span className={`mt-1 h-3.5 w-3.5 shrink-0 rounded border border-line-strong ${b.props?.checked ? 'bg-accent' : ''}`} aria-hidden /><div className="min-w-0 flex-1">{renderInline(b.content)}{children}</div></div>;
      case 'quote':
        return <div key={key} className="border-l-2 border-line-strong pl-3 text-fg-muted">{renderInline(b.content)}{children}</div>;
      case 'codeBlock':
        return <pre key={key} className="overflow-x-auto rounded-md bg-surface-3 p-2 font-mono text-[12.5px]">{inlineText(b.content)}</pre>;
      case 'table': {
        const rows = tableRows(b.content);
        return (
          <div key={key} className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={ri}>
                    {r.map((c, ci) => (
                      <td key={ci} className={`border border-line px-2 py-1 ${ri === 0 ? 'font-semibold' : ''}`}>{renderInline(c)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case 'divider':
        return <hr key={key} className="border-line" />;
      default: {
        const text = renderInline(b.content);
        return <div key={key}>{text}{children}</div>;
      }
    }
  });
}

/** Provide the editor's Markdown parser to previews. */
export function AiEditorHostWithParser({ editor, pageId }: { editor: WorkspaceEditor; pageId: string }) {
  const parse = useCallback(
    (md: string) => {
      try {
        return (editor.tryParseMarkdownToBlocks(md) as unknown as LooseBlock[]) ?? [];
      } catch {
        return fallbackParse(md);
      }
    },
    [editor]
  );
  return (
    <ParserContext.Provider value={parse}>
      <AiEditorHost editor={editor} pageId={pageId} />
    </ParserContext.Provider>
  );
}
