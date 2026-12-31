/**
 * MdBlock[] → Markdown (CommonMark + GFM tables/task lists), the inverse of ./parse.ts.
 *
 * Intentional normalisation on export (documented for the round-trip tests):
 *  - empty paragraphs are dropped; colours, alignment and toggleable headings aren't kept;
 *  - children of paragraphs / headings (Markdown can't nest them) follow their parent;
 *  - embeds, files, videos, audio and Drive files become links; buttons are skipped;
 *  - inline databases are written via `opts.database` (e.g. a link to an exported CSV);
 *  - tabs become a bold tab title followed by the tab's content.
 */
import { escapeText, serializeInline } from './inline';
import type { MdBlock, MdInline, SerializeOptions } from './types';

const LIST_TYPES = new Set(['bulletListItem', 'numberedListItem', 'checkListItem']);

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));

/** Escape characters that would start a block construct at the beginning of a line. */
function escapeLineStart(line: string): string {
  return line.replace(/^(\s*)([#>+\-=]|\d+(?=[.)]))/, (_m, ws: string, c: string) => (/^\d/.test(c) ? `${ws}${c}\\` : `${ws}\\${c}`));
}

function inlineBlockText(content: MdInline[] | undefined, opts: SerializeOptions): string {
  const md = serializeInline(content || [], opts);
  return md
    .split('\n')
    .map((l) => escapeLineStart(l))
    .join('\n');
}

function indent(text: string, by: string): string {
  return text
    .split('\n')
    .map((l) => (l ? by + l : l))
    .join('\n');
}

function fenceFor(text: string, ch = '`'): string {
  let longest = 0;
  for (const m of text.match(new RegExp(`${ch === '`' ? '`' : '~'}{3,}`, 'g')) || []) longest = Math.max(longest, m.length);
  return ch.repeat(Math.max(3, longest + 1));
}

function linkLine(label: string, url: string): string {
  if (!/^(https?:|mailto:)/i.test(url)) return escapeText(label);
  return `[${escapeText(label)}](${/[\s()<>]/.test(url) ? `<${url}>` : url})`;
}

function tableMd(block: MdBlock, opts: SerializeOptions): string {
  const rows = block.rows || [];
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length), 1);
  const cell = (c: MdInline[] | undefined) => serializeInline(c || [], opts, '<br>').replace(/\n/g, '<br>') || ' ';
  const line = (r: MdInline[][]) => `| ${Array.from({ length: width }, (_, k) => cell(r[k])).join(' | ')} |`;
  const [header, ...body] = rows;
  return [line(header), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body.map(line)].join('\n');
}

interface Rendered {
  text: string;
  /** List items join their neighbours with a single newline (tight lists). */
  list: string | null;
}

function renderBlock(block: MdBlock, opts: SerializeOptions, number: number): Rendered | Rendered[] | null {
  const p = block.props || {};
  const children = block.children || [];
  const childMd = () => blocksToMarkdown(children, opts);

  switch (block.type) {
    case 'paragraph': {
      const text = inlineBlockText(block.content, opts);
      const out: Rendered[] = text.trim() ? [{ text, list: null }] : [];
      if (children.length) out.push({ text: childMd(), list: null });
      return out;
    }
    case 'heading': {
      const level = Math.min(Math.max(Number(p.level) || 1, 1), 6);
      const text = serializeInline(block.content || [], opts).replace(/\n/g, ' ');
      const out: Rendered[] = [{ text: `${'#'.repeat(level)} ${text}`.trimEnd(), list: null }];
      if (children.length) out.push({ text: childMd(), list: null });
      return out;
    }
    case 'bulletListItem':
    case 'numberedListItem':
    case 'checkListItem': {
      const marker =
        block.type === 'numberedListItem' ? `${number}.` : block.type === 'checkListItem' ? `- [${p.checked === true || p.checked === 'true' ? 'x' : ' '}]` : '-';
      const pad = block.type === 'numberedListItem' ? ' '.repeat(`${number}. `.length) : '  ';
      const text = inlineBlockText(block.content, opts);
      let md = `${marker}${text ? ` ${indent(text, pad).slice(pad.length)}` : ''}`;
      if (children.length) {
        const sep = LIST_TYPES.has(children[0].type) ? '\n' : '\n\n';
        md += sep + indent(childMd(), pad);
      }
      return { text: md, list: block.type };
    }
    case 'toggleListItem': {
      const summary = serializeInline(block.content || [], opts).replace(/\n/g, ' ');
      return { text: `<details>\n<summary>${summary}</summary>\n\n${children.length ? `${childMd()}\n\n` : ''}</details>`, list: null };
    }
    case 'quote': {
      const parts = [inlineBlockText(block.content, opts), children.length ? childMd() : ''].filter((s) => s.trim());
      const body = parts.join('\n\n') || '';
      return { text: body.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n'), list: null };
    }
    case 'callout': {
      const tone = str(p.tone);
      const open = tone && tone !== 'default' ? `<aside data-tone="${tone.replace(/[^a-z]/gi, '')}">` : '<aside>';
      const text = inlineBlockText(block.content, opts);
      const emoji = str(p.emoji) || '💡';
      const body = [`${emoji} ${text}`.trimEnd(), children.length ? childMd() : ''].filter(Boolean).join('\n\n');
      return { text: `${open}\n${body}\n</aside>`, list: null };
    }
    case 'codeBlock': {
      const code = (block.content || []).map((r) => (r.type === 'text' ? r.text : r.label)).join('');
      const lang = str(p.language);
      const fence = fenceFor(code);
      return { text: `${fence}${lang && lang !== 'text' ? lang : ''}\n${code}\n${fence}`, list: null };
    }
    case 'divider':
      return { text: '---', list: null };
    case 'toc':
      return { text: '[TOC]', list: null };
    case 'image': {
      const url = str(p.url);
      if (!url) return null;
      const alt = str(p.caption) || str(p.name);
      return { text: `![${escapeText(alt)}](${/[\s()<>]/.test(url) ? `<${url}>` : url})`, list: null };
    }
    case 'file':
    case 'video':
    case 'audio':
    case 'embed': {
      const url = str(p.url);
      return url ? { text: linkLine(str(p.name) || str(p.caption) || url, url), list: null } : null;
    }
    case 'driveEmbed': {
      const url = str(p.webViewLink);
      return url ? { text: linkLine(str(p.name) || 'Google Drive file', url), list: null } : null;
    }
    case 'pageLink': {
      const id = str(p.pageId);
      if (!id) return null;
      const title = opts.pageTitle?.(id) || 'Untitled';
      const href = opts.pageHref?.(id);
      return { text: href ? `[${escapeText(title)}](${/[\s()<>]/.test(href) ? `<${href}>` : href})` : escapeText(title), list: null };
    }
    case 'database': {
      const text = opts.database?.(str(p.databaseId));
      return text ? { text, list: null } : null;
    }
    case 'table':
      return { text: tableMd(block, opts), list: null };
    case 'tabs':
      return children.length ? { text: childMd(), list: null } : null;
    case 'tabPanel': {
      const title = `**${escapeText(str(p.title) || 'Tab')}**`;
      return { text: children.length ? `${title}\n\n${childMd()}` : title, list: null };
    }
    case 'button':
      return null;
    default: {
      const text = inlineBlockText(block.content, opts);
      const out: Rendered[] = text.trim() ? [{ text, list: null }] : [];
      if (children.length) out.push({ text: childMd(), list: null });
      return out;
    }
  }
}

/** Blocks → Markdown (no trailing newline). */
export function blocksToMarkdown(blocks: MdBlock[], opts: SerializeOptions = {}): string {
  const parts: Rendered[] = [];
  let number = 0;
  let prevType: string | null = null;
  for (const block of blocks) {
    number = block.type === 'numberedListItem' ? (prevType === 'numberedListItem' ? number + 1 : 1) : 0;
    prevType = block.type;
    const r = renderBlock(block, opts, number);
    if (!r) continue;
    for (const part of Array.isArray(r) ? r : [r]) if (part.text.trim()) parts.push(part);
  }
  let out = '';
  parts.forEach((part, k) => {
    if (k > 0) out += part.list && parts[k - 1].list === part.list ? '\n' : '\n\n';
    out += part.text;
  });
  return out;
}
