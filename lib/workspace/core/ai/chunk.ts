/**
 * Page text → chunks for Ask the workspace (notionprd.md §9.2.2: "~800 tokens, 100 overlap").
 * Pure and framework-free, except `ydocLines` which walks a page's Yjs document so headings
 * are known (chunks prefer to start at a heading and remember the heading they sit under).
 *
 * Token counts are estimated at ≈4 characters per token (config.estimateTokens), which is
 * close enough for budgeting: the embedding model truncates far above our chunk size.
 */
import * as Y from 'yjs';
import { YDOC_FRAGMENT } from '../../shared/config';

export interface TextLine {
  text: string;
  /** 1–3 for headings. */
  heading?: number;
}

export interface TextChunk {
  index: number;
  text: string;
  /** Nearest heading above the chunk's first line (for citations and the embedding prefix). */
  heading: string | null;
}

export interface ChunkOptions {
  maxTokens?: number;
  overlapTokens?: number;
  /** Characters per token used for the estimate. */
  charsPerToken?: number;
}

export const CHUNK_TOKENS = 800;
export const CHUNK_OVERLAP_TOKENS = 100;
/** Pages longer than this many chunks are indexed up to the cap (cost guard). */
export const MAX_CHUNKS_PER_PAGE = 60;

const BLOCK_ELEMENTS = new Set(['blockContainer', 'blockGroup']);

/** One line per block, headings marked. Mirrors derive.ts's walk (text, mentions). */
export function ydocLines(doc: Y.Doc): TextLine[] {
  const lines: TextLine[] = [];
  let line = '';
  let heading: number | undefined;
  const flush = () => {
    const t = line.replace(/\s+/g, ' ').trim();
    if (t) lines.push(heading ? { text: t, heading } : { text: t });
    line = '';
    heading = undefined;
  };
  const visit = (node: unknown) => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert: unknown }[]) if (typeof op.insert === 'string') line += op.insert;
      return;
    }
    if (node instanceof Y.XmlElement) {
      const name = node.nodeName;
      const attrs = node.getAttributes() as Record<string, unknown>;
      if (name === 'heading') heading = Math.min(3, Math.max(1, Number(attrs.level) || 1));
      if (name === 'mention' && attrs.label) line += `@${String(attrs.label)}`;
      if (name === 'checkListItem') line += attrs.checked === true || attrs.checked === 'true' ? '[x] ' : '[ ] ';
      if (name === 'bulletListItem' || name === 'numberedListItem') line += '• ';
      const isBlock = BLOCK_ELEMENTS.has(name);
      if (isBlock) flush();
      node.toArray().forEach(visit);
      if (isBlock) flush();
      return;
    }
    if (node instanceof Y.XmlFragment) node.toArray().forEach(visit);
  };
  visit(doc.getXmlFragment(YDOC_FRAGMENT));
  flush();
  return lines;
}

/** Plain text → lines (Markdown-style `#` headings are recognised). */
export function textLines(text: string): TextLine[] {
  return text
    .split(/\r?\n/)
    .map((raw) => raw.trim())
    .filter(Boolean)
    .map((t) => {
      const m = /^(#{1,3})\s+(.*)$/.exec(t);
      return m ? { text: m[2], heading: m[1].length } : { text: t };
    });
}

/** Split an over-long line at sentence / word boundaries into pieces of at most `max` chars. */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '));
    if (cut < max * 0.5) cut = window.lastIndexOf(' ');
    if (cut < max * 0.3) cut = max - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** The last ~`chars` characters of `text`, starting at a word boundary. */
function tail(text: string, chars: number): string {
  if (chars <= 0) return '';
  if (text.length <= chars) return text;
  const slice = text.slice(text.length - chars);
  const space = slice.indexOf(' ');
  return (space >= 0 && space < chars / 2 ? slice.slice(space + 1) : slice).trim();
}

/**
 * Greedy, heading-aware chunking: lines are packed up to `maxTokens`; a heading starts a new
 * chunk once the current one is at least 40% full; each new chunk repeats the last
 * `overlapTokens` of the previous one so a fact split across the boundary is still found.
 */
export function chunkLines(lines: TextLine[], opts: ChunkOptions = {}): TextChunk[] {
  const cpt = opts.charsPerToken ?? 4;
  const maxChars = Math.max(200, (opts.maxTokens ?? CHUNK_TOKENS) * cpt);
  const overlapChars = Math.min(Math.floor(maxChars / 2), Math.max(0, (opts.overlapTokens ?? CHUNK_OVERLAP_TOKENS) * cpt));

  const chunks: TextChunk[] = [];
  let parts: string[] = [];
  let size = 0;
  let currentHeading: string | null = null;
  let chunkHeading: string | null = null;
  let hasNew = false;

  const emit = (carryOverlap: boolean) => {
    if (!hasNew) return;
    const text = parts.join('\n').trim();
    if (text) chunks.push({ index: chunks.length, text, heading: chunkHeading });
    const carry = carryOverlap ? tail(text, overlapChars) : '';
    parts = carry ? [carry] : [];
    size = carry.length;
    chunkHeading = currentHeading;
    hasNew = false;
  };

  for (const line of lines) {
    if (line.heading) {
      if (size >= maxChars * 0.4 && hasNew) emit(false);
      currentHeading = line.text;
      if (!hasNew) chunkHeading = currentHeading;
    }
    for (const piece of splitLong(line.text, maxChars - overlapChars)) {
      const add = piece.length + (parts.length ? 1 : 0);
      if (size + add > maxChars && hasNew) emit(true);
      parts.push(line.heading ? `${'#'.repeat(line.heading)} ${piece}` : piece);
      size += piece.length + 1;
      hasNew = true;
    }
  }
  emit(false);
  return chunks;
}

export function chunkText(text: string, opts: ChunkOptions = {}): TextChunk[] {
  return chunkLines(textLines(text), opts);
}

/** What gets embedded for a chunk: the page title and heading give it context. */
export function embeddingInput(title: string, chunk: Pick<TextChunk, 'text' | 'heading'>): string {
  return [title || 'Untitled', chunk.heading && chunk.heading !== title ? chunk.heading : null, chunk.text].filter(Boolean).join('\n');
}

/** FNV-1a 64-bit-ish hash (two 32-bit lanes) as hex: cheap change detection, not security. */
export function textHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822507) ^ (h2 >>> 13);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
