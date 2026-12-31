/**
 * Markdown → MdBlock[] (BlockNote block JSON). Block syntax: ATX and setext headings,
 * paragraphs, bulleted / numbered / task lists with nesting, block quotes, fenced code with
 * language, thematic breaks, GFM tables, images on their own line, `<details>` toggles,
 * `<aside>` callouts (Notion's export format), `[TOC]`.
 *
 * Intentional normalisation: indented (4-space) code blocks are read as paragraphs, numbered
 * lists restart at 1, list "looseness" isn't kept, HTML other than the tags above is kept as
 * text, and a paragraph that is only a link to another imported page becomes a sub-page
 * link block.
 */
import { inlineText, parseInline } from './inline';
import type { MdBlock, MdInline, ParseOptions } from './types';

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST = /^( *)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const IMAGE_LINE = /^\s*!\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/;

const expandTabs = (line: string) => line.replace(/^\t+/, (t) => '    '.repeat(t.length));
const indentOf = (line: string) => /^ */.exec(line)![0].length;
const isBlank = (line: string) => !line.trim();

function isBlockStart(line: string): boolean {
  return FENCE.test(line) || ATX.test(line) || HR.test(line) || LIST.test(line) || QUOTE.test(line) || /^\s*<(details|aside)\b/i.test(line);
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '\\|';
      i++;
    } else if (ch === '`') {
      inCode = !inCode;
      cur += ch;
    } else if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

class Parser {
  constructor(private opts: ParseOptions) {}

  inline(text: string): MdInline[] {
    return parseInline(text, this.opts);
  }

  blocks(lines: string[]): MdBlock[] {
    const out: MdBlock[] = [];
    let i = 0;
    const n = lines.length;
    while (i < n) {
      const line = lines[i];
      if (isBlank(line)) {
        i++;
        continue;
      }

      // Fenced code
      const fence = FENCE.exec(line);
      if (fence) {
        const [, indent, marker, lang] = fence;
        const body: string[] = [];
        let j = i + 1;
        const closer = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`);
        while (j < n && !closer.test(lines[j])) {
          body.push(lines[j].startsWith(indent) ? lines[j].slice(indent.length) : lines[j].trimStart());
          j++;
        }
        const text = body.join('\n');
        out.push({ type: 'codeBlock', props: { language: lang || 'text' }, content: text ? [{ type: 'text', text }] : [] });
        i = j + 1;
        continue;
      }

      const atx = ATX.exec(line);
      if (atx) {
        const text = (atx[2] || '').replace(/(^|[ \t]+)#+[ \t]*$/, '');
        out.push({ type: 'heading', props: { level: atx[1].length }, content: this.inline(text) });
        i++;
        continue;
      }

      if (HR.test(line)) {
        out.push({ type: 'divider' });
        i++;
        continue;
      }

      // <details><summary>…</summary> … </details> → toggle list item
      if (/^\s*<details\b[^>]*>/i.test(line)) {
        const { block, next } = this.details(lines, i);
        out.push(block);
        i = next;
        continue;
      }

      // <aside> … </aside> → callout (Notion exports callouts this way)
      if (/^\s*<aside\b[^>]*>/i.test(line)) {
        const { block, next } = this.aside(lines, i);
        out.push(block);
        i = next;
        continue;
      }

      const list = LIST.exec(line);
      if (list) {
        const { block, next } = this.listItem(lines, i, list);
        out.push(block);
        i = next;
        continue;
      }

      if (QUOTE.test(line)) {
        const inner: string[] = [];
        let j = i;
        while (j < n && !isBlank(lines[j]) && QUOTE.test(lines[j])) {
          inner.push(QUOTE.exec(lines[j])![1]);
          j++;
          // A blank `>` line keeps the quote going; a truly blank line ends it.
        }
        const parsed = this.blocks(inner);
        const first = parsed[0];
        if (first && first.type === 'paragraph') {
          out.push({ type: 'quote', content: first.content || [], ...(parsed.length > 1 ? { children: parsed.slice(1) } : {}) });
        } else {
          out.push({ type: 'quote', content: [], ...(parsed.length ? { children: parsed } : {}) });
        }
        i = j;
        continue;
      }

      // GFM table
      if (line.includes('|') && i + 1 < n && TABLE_DELIM.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const header = splitRow(line);
        const rows: MdInline[][][] = [header.map((c) => this.cell(c))];
        let j = i + 2;
        while (j < n && !isBlank(lines[j]) && lines[j].includes('|')) {
          const cells = splitRow(lines[j]);
          const row = header.map((_, k) => this.cell(cells[k] ?? ''));
          rows.push(row);
          j++;
        }
        out.push({ type: 'table', rows, headerRows: 1 });
        i = j;
        continue;
      }

      // Paragraph (with setext heading detection)
      const para: string[] = [line.trimStart()];
      let j = i + 1;
      let setext = 0;
      while (j < n && !isBlank(lines[j])) {
        if (/^ {0,3}=+\s*$/.test(lines[j])) {
          setext = 1;
          j++;
          break;
        }
        if (/^ {0,3}-+\s*$/.test(lines[j])) {
          setext = 2;
          j++;
          break;
        }
        if (isBlockStart(lines[j]) && !/^ {4,}/.test(lines[j])) break;
        para.push(lines[j].trimStart());
        j++;
      }
      i = j;
      const text = para.join('\n');
      if (setext) {
        out.push({ type: 'heading', props: { level: setext }, content: this.inline(text) });
        continue;
      }
      out.push(this.paragraph(text));
    }
    return out;
  }

  cell(raw: string): MdInline[] {
    return this.inline(raw.replace(/\\\|/g, '|'));
  }

  paragraph(text: string): MdBlock {
    const trimmed = text.trim();
    if (/^\[TOC\]$/i.test(trimmed)) return { type: 'toc' };
    const img = IMAGE_LINE.exec(trimmed);
    if (img) {
      const rawSrc = img[2].startsWith('<') ? img[2].slice(1, -1) : img[2];
      const alt = inlineText(parseInline(img[1]));
      const src = this.opts.resolveImage ? this.opts.resolveImage(rawSrc) : /^https?:/i.test(rawSrc) ? rawSrc : null;
      if (src) return { type: 'image', props: { url: src, caption: alt } };
      return { type: 'paragraph', content: alt ? [{ type: 'text', text: alt, styles: { italic: true } }] : [] };
    }
    const content = this.inline(text);
    // A paragraph that is just a link to another imported page: Notion's sub-page reference.
    if (content.length === 1 && content[0].type === 'mention' && content[0].kind === 'page' && /^\[[^\n]*\]\([^\n]*\)$/.test(trimmed)) {
      return { type: 'pageLink', props: { pageId: content[0].id } };
    }
    return { type: 'paragraph', content };
  }

  listItem(lines: string[], i: number, m: RegExpExecArray): { block: MdBlock; next: number } {
    const indent = m[1].length;
    const marker = m[2];
    const spaces = m[3] ? Math.min(m[3].length, 4) : 1;
    const contentCol = indent + marker.length + spaces;
    let text = m[4] ?? '';
    let type = /^\d/.test(marker) ? 'numberedListItem' : 'bulletListItem';
    const props: Record<string, boolean> = {};
    const task = /^\[([ xX])\](?:[ \t]+|$)(.*)$/.exec(text);
    if (task && type === 'bulletListItem') {
      type = 'checkListItem';
      props.checked = task[1] !== ' ';
      text = task[2];
    }
    const childLines: string[] = [];
    let sawBlank = false;
    let j = i + 1;
    while (j < lines.length) {
      const line = lines[j];
      if (isBlank(line)) {
        let k = j + 1;
        while (k < lines.length && isBlank(lines[k])) k++;
        if (k < lines.length && indentOf(lines[k]) >= contentCol) {
          for (; j < k; j++) childLines.push('');
          sawBlank = true;
          continue;
        }
        break;
      }
      const ind = indentOf(line);
      if (ind >= contentCol) {
        const body = line.slice(contentCol);
        if (!sawBlank && !childLines.length && !isBlockStart(body)) text += `\n${body}`;
        else childLines.push(body);
        j++;
        continue;
      }
      // Lazy continuation of the item's first paragraph.
      if (!sawBlank && !childLines.length && !isBlockStart(line)) {
        text += `\n${line.trim()}`;
        j++;
        continue;
      }
      break;
    }
    const block: MdBlock = { type, content: this.inline(text) };
    if (Object.keys(props).length) block.props = props;
    const children = this.blocks(childLines);
    if (children.length) block.children = children;
    return { block, next: j };
  }

  /** Lines between an opening tag and its matching closing tag (nesting-aware). */
  private section(lines: string[], i: number, tag: string): { inner: string[]; next: number; open: string } {
    const token = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, 'gi');
    const first = lines[i];
    const openMatch = new RegExp(`<${tag}\\b[^>]*>`, 'i').exec(first)!;
    const open = openMatch[0];
    const inner: string[] = [];
    let depth = 1;
    for (let j = i; j < lines.length; j++) {
      const line = j === i ? first.slice(openMatch.index + open.length) : lines[j];
      token.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = token.exec(line))) {
        depth += m[0].startsWith('</') ? -1 : 1;
        if (depth === 0) {
          const before = line.slice(0, m.index);
          if (before.trim()) inner.push(before);
          return { inner, next: j + 1, open };
        }
      }
      if (j > i || line.trim()) inner.push(line);
    }
    return { inner, next: lines.length, open };
  }

  details(lines: string[], i: number): { block: MdBlock; next: number } {
    const { inner, next } = this.section(lines, i, 'details');
    let summary = '';
    const body = [...inner];
    const joined = body.join('\n');
    const sm = /<summary>([\s\S]*?)<\/summary>/i.exec(joined);
    let remaining = joined;
    if (sm) {
      summary = sm[1].trim();
      remaining = joined.slice(0, sm.index) + joined.slice(sm.index + sm[0].length);
    }
    const children = this.blocks(remaining.split('\n'));
    const block: MdBlock = { type: 'toggleListItem', content: this.inline(summary) };
    if (children.length) block.children = children;
    return { block, next };
  }

  aside(lines: string[], i: number): { block: MdBlock; next: number } {
    const { inner, next, open } = this.section(lines, i, 'aside');
    const tone = /data-tone="([a-z]+)"/i.exec(open)?.[1];
    const parsed = this.blocks(inner);
    let content: MdInline[] = [];
    let children = parsed;
    if (parsed[0]?.type === 'paragraph') {
      content = parsed[0].content || [];
      children = parsed.slice(1);
    }
    // Leading emoji (Notion puts the callout icon first).
    let emoji = '💡';
    const first = content[0];
    if (first && first.type === 'text') {
      const em = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u.exec(first.text);
      if (em) {
        emoji = em[1];
        const rest = first.text.slice(em[0].length);
        content = rest ? [{ ...first, text: rest }, ...content.slice(1)] : content.slice(1);
      }
    }
    const block: MdBlock = { type: 'callout', props: { emoji, tone: tone || 'default' }, content };
    if (children.length) block.children = children;
    return { block, next };
  }
}

/** Split Markdown into lines (CRLF / CR / BOM tolerant, leading tabs expanded). */
export function markdownLines(md: string): string[] {
  return md.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').map(expandTabs);
}

/** Markdown → blocks. */
export function markdownToBlocks(md: string, opts: ParseOptions = {}): MdBlock[] {
  return new Parser(opts).blocks(markdownLines(md));
}

/**
 * Markdown → { title, blocks }: a leading `# Heading` becomes the page title (as Notion and
 * most exporters write it) and is removed from the content.
 */
export function markdownToPage(md: string, opts: ParseOptions = {}): { title: string | null; blocks: MdBlock[] } {
  const blocks = markdownToBlocks(md, opts);
  const first = blocks[0];
  if (first && first.type === 'heading' && first.props?.level === 1 && !first.children?.length) {
    return { title: inlineText(first.content || []).trim() || null, blocks: blocks.slice(1) };
  }
  return { title: null, blocks };
}
