/**
 * Inline Markdown ⇄ MdInline runs. Supports **bold**, _italic_ / *italic*, ~~strike~~,
 * `code`, <u>underline</u>, [links](url), <autolinks>, backslash escapes, hard breaks
 * (backslash or two spaces before a newline, <br>) and a few HTML entities.
 *
 * The serializer writes a canonical form the parser reads back exactly (see
 * __tests__/markdown.test.ts). Intentional normalisation on import: soft line breaks become
 * spaces; bare URLs stay plain text; inline images become links.
 */
import { SAFE_URL, type MdInline, type MdStyles, type ParseOptions, type SerializeOptions } from './types';

const PUNCT = /[!-/:-@[-`{-~]/;
const ALNUM = /[\p{L}\p{N}]/u;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

const runLen = (s: string, i: number, c: string) => {
  let j = i;
  while (s[j] === c) j++;
  return j - i;
};

function findCodeClose(s: string, from: number, len: number): number {
  let j = from;
  while (j < s.length) {
    if (s[j] === '`') {
      const r = runLen(s, j, '`');
      if (r === len) return j;
      j += r;
    } else j++;
  }
  return -1;
}

interface LinkMatch {
  text: string;
  href: string;
  end: number;
}

/** `[text](dest "title")` starting at s[i] === '['. */
export function parseLinkAt(s: string, i: number): LinkMatch | null {
  let depth = 0;
  let k = i;
  for (; k < s.length; k++) {
    const ch = s[k];
    if (ch === '\\') {
      k++;
      continue;
    }
    if (ch === '`') {
      const r = runLen(s, k, '`');
      const close = findCodeClose(s, k + r, r);
      if (close >= 0) k = close + r - 1;
      else k += r - 1;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) break;
    }
  }
  if (depth !== 0 || s[k + 1] !== '(') return null;
  const text = s.slice(i + 1, k);
  let j = k + 2;
  while (s[j] === ' ') j++;
  let href = '';
  if (s[j] === '<') {
    const close = s.indexOf('>', j);
    if (close < 0) return null;
    href = s.slice(j + 1, close);
    j = close + 1;
  } else {
    let parens = 0;
    const start = j;
    for (; j < s.length; j++) {
      const ch = s[j];
      if (ch === '\\' && j + 1 < s.length) {
        j++;
        continue;
      }
      if (ch === '(') parens++;
      else if (ch === ')') {
        if (parens === 0) break;
        parens--;
      } else if (/\s/.test(ch)) break;
    }
    href = s.slice(start, j).replace(/\\([!-/:-@[-`{-~])/g, '$1');
  }
  while (s[j] === ' ') j++;
  if (s[j] === '"' || s[j] === "'") {
    const q = s[j];
    const close = s.indexOf(q, j + 1);
    if (close < 0) return null;
    j = close + 1;
    while (s[j] === ' ') j++;
  }
  if (s[j] !== ')') return null;
  return { text, href: href.trim(), end: j + 1 };
}

function findClose(s: string, from: number, c: string, len: number): number {
  let j = from;
  while (j < s.length) {
    const ch = s[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '`') {
      const r = runLen(s, j, '`');
      const close = findCodeClose(s, j + r, r);
      j = close >= 0 ? close + r : j + r;
      continue;
    }
    if (ch === '[') {
      const link = parseLinkAt(s, j);
      if (link) {
        j = link.end;
        continue;
      }
    }
    if (ch === c) {
      const r = runLen(s, j, c);
      const prev = s[j - 1] ?? ' ';
      const canClose = j > from && prev.trim() !== '';
      // A run of exactly the delimiter closes it; a run of 3+ closes this one with its
      // last characters (the inner emphasis closes first, e.g. `**a _b_**`, `***a***`).
      if (canClose && (r === len || (r >= 3 && c !== '~'))) return j + r - len;
      j += r;
      continue;
    }
    j++;
  }
  return -1;
}

export function defaultResolveLink(href: string) {
  return SAFE_URL.test(href) ? ({ kind: 'url', href } as const) : null;
}

/** Plain text of inline Markdown (for labels). */
export function inlineText(runs: MdInline[]): string {
  return runs.map((r) => (r.type === 'text' ? r.text : r.label)).join('');
}

function sameMarks(a: MdInline, b: MdInline): boolean {
  if (a.type !== 'text' || b.type !== 'text') return false;
  if ((a.href || '') !== (b.href || '')) return false;
  const sa = a.styles || {};
  const sb = b.styles || {};
  return !!sa.bold === !!sb.bold && !!sa.italic === !!sb.italic && !!sa.underline === !!sb.underline && !!sa.strike === !!sb.strike && !!sa.code === !!sb.code;
}

/** Merge adjacent runs with identical marks and drop empty ones. */
export function normalizeRuns(runs: MdInline[]): MdInline[] {
  const out: MdInline[] = [];
  for (const r of runs) {
    if (r.type === 'text' && !r.text) continue;
    const last = out[out.length - 1];
    if (last && last.type === 'text' && r.type === 'text' && sameMarks(last, r)) {
      out[out.length - 1] = { ...last, text: last.text + r.text };
    } else out.push(r);
  }
  return out;
}

function cleanStyles(styles: MdStyles): MdStyles | undefined {
  const out: MdStyles = {};
  for (const k of ['bold', 'italic', 'underline', 'strike', 'code'] as const) if (styles[k]) out[k] = true;
  return Object.keys(out).length ? out : undefined;
}

function textRun(text: string, styles: MdStyles, href?: string): MdInline {
  const run: MdInline = { type: 'text', text };
  const st = cleanStyles(styles);
  if (st) run.styles = st;
  if (href) run.href = href;
  return run;
}

function parseInto(s: string, styles: MdStyles, href: string | undefined, opts: ParseOptions, out: MdInline[]) {
  let buf = '';
  const flush = () => {
    if (buf) out.push(textRun(buf, styles, href));
    buf = '';
  };
  const resolve = opts.resolveLink || defaultResolveLink;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      if (s[i + 1] === '\n') {
        buf += '\n';
        i += 2;
        while (s[i] === ' ') i++;
        continue;
      }
      if (PUNCT.test(s[i + 1])) {
        buf += s[i + 1];
        i += 2;
        continue;
      }
    }
    if (c === '\n') {
      if (/ {2,}$/.test(buf)) buf = buf.replace(/ +$/, '') + '\n';
      else buf = buf.replace(/ +$/, '') + ' ';
      i++;
      while (s[i] === ' ') i++;
      continue;
    }
    if (c === '`') {
      const r = runLen(s, i, '`');
      const close = findCodeClose(s, i + r, r);
      if (close >= 0) {
        flush();
        let code = s.slice(i + r, close).replace(/\n/g, ' ');
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        out.push(textRun(code, { ...styles, code: true }, href));
        i = close + r;
        continue;
      }
      buf += s.slice(i, i + r);
      i += r;
      continue;
    }
    if (c === '<') {
      const rest = s.slice(i, i + 200);
      if (rest.startsWith('<u>')) {
        const end = s.indexOf('</u>', i + 3);
        if (end > 0) {
          flush();
          parseInto(s.slice(i + 3, end), { ...styles, underline: true }, href, opts, out);
          i = end + 4;
          continue;
        }
      }
      const br = /^<br\s*\/?>/i.exec(rest);
      if (br) {
        buf += '\n';
        i += br[0].length;
        continue;
      }
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest);
      if (auto) {
        flush();
        const target = href ? null : resolve(auto[1]);
        out.push(textRun(auto[1], styles, target?.kind === 'url' ? target.href : href));
        i += auto[0].length;
        continue;
      }
    }
    if (c === '&') {
      const m = /^&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,6});/i.exec(s.slice(i, i + 12));
      if (m) {
        const name = m[1];
        let ch: string | undefined;
        if (name[0] === '#') {
          const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
          if (code > 0 && code < 0x110000) ch = String.fromCodePoint(code);
        } else ch = ENTITIES[name.toLowerCase()];
        if (ch !== undefined) {
          buf += ch;
          i += m[0].length;
          continue;
        }
      }
    }
    if (c === '!' && s[i + 1] === '[') {
      const link = parseLinkAt(s, i + 1);
      if (link) {
        flush();
        const src = opts.resolveImage ? opts.resolveImage(link.href) : SAFE_URL.test(link.href) ? link.href : null;
        out.push(textRun(link.text || 'Image', styles, href || src || undefined));
        i = link.end;
        continue;
      }
    }
    if (c === '[' && !href) {
      const link = parseLinkAt(s, i);
      if (link) {
        flush();
        const target = resolve(link.href);
        if (target?.kind === 'page') {
          const inner: MdInline[] = [];
          parseInto(link.text, {}, undefined, { ...opts, resolveLink: () => null }, inner);
          out.push({ type: 'mention', kind: 'page', id: target.id, label: inlineText(inner) || target.label || '' });
        } else {
          parseInto(link.text, styles, target?.kind === 'url' ? target.href : undefined, opts, out);
        }
        i = link.end;
        continue;
      }
    }
    if (c === '*' || c === '_' || c === '~') {
      const r = runLen(s, i, c);
      const prev = i > 0 ? s[i - 1] : ' ';
      const next = s[i + r] ?? ' ';
      const canOpen = next.trim() !== '' && !(c === '_' && ALNUM.test(prev));
      let len = 0;
      let style: keyof MdStyles = 'italic';
      if (canOpen) {
        if (c === '~') {
          if (r === 2) {
            len = 2;
            style = 'strike';
          }
        } else if (r >= 2) {
          len = 2;
          style = 'bold';
        } else {
          len = 1;
          style = 'italic';
        }
      }
      if (len) {
        const close = findClose(s, i + len, c, len);
        if (close >= 0) {
          flush();
          parseInto(s.slice(i + len, close), { ...styles, [style]: true }, href, opts, out);
          i = close + len;
          continue;
        }
      }
      buf += s.slice(i, i + r);
      i += r;
      continue;
    }
    buf += c;
    i++;
  }
  flush();
}

/** Inline Markdown → runs. Links to other pages (per `resolveLink`) become page mentions. */
export function parseInline(src: string, opts: ParseOptions = {}): MdInline[] {
  const out: MdInline[] = [];
  parseInto(src, {}, undefined, opts, out);
  return normalizeRuns(out);
}

// ---------------------------------------------------------------------------
// Serialize
// ---------------------------------------------------------------------------

/** Escape text so the parser reads it back literally. */
export function escapeText(text: string): string {
  return text.replace(/[\\*_`~[\]<|]/g, (c) => `\\${c}`).replace(/&(?=#?[a-z0-9]{1,7};)/gi, '\\&');
}

function codeSpan(text: string): string {
  let longest = 0;
  for (const m of text.match(/`+/g) || []) longest = Math.max(longest, m.length);
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim()) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function linkDest(href: string): string {
  return /[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href;
}

type Mark = 'bold' | 'italic' | 'strike' | 'underline';
const MARK_ORDER: Mark[] = ['bold', 'italic', 'strike', 'underline'];

/** Styled runs (no links) → Markdown with properly nested emphasis. */
function serializeStyled(runs: { text: string; styles?: MdStyles }[], newline: string): string {
  let out = '';
  const stack: { mark: Mark; close: string }[] = [];
  let pendingWs = '';

  const text = (s: string) => escapeText(s).split('\n').join(newline);
  const closeAll = (keep: Set<Mark>) => {
    // Pop until every open mark is wanted (closing an unwanted one closes those above it too).
    let idx = stack.findIndex((m) => !keep.has(m.mark));
    if (idx < 0) return;
    while (stack.length > idx) out += stack.pop()!.close;
  };

  for (const run of runs) {
    const st = run.styles || {};
    const isCode = !!st.code;
    const lead = isCode ? '' : /^\s*/.exec(run.text)![0];
    const trail = isCode ? '' : /\s*$/.exec(run.text.slice(lead.length))![0];
    const core = isCode ? run.text : run.text.slice(lead.length, run.text.length - trail.length);
    if (!core) {
      pendingWs += run.text;
      continue;
    }
    const want = new Set(MARK_ORDER.filter((m) => st[m]));
    closeAll(want);
    out += text(pendingWs + lead);
    pendingWs = '';
    for (const mark of MARK_ORDER) {
      if (!want.has(mark) || stack.some((m) => m.mark === mark)) continue;
      let open: string;
      let close: string;
      if (mark === 'bold') [open, close] = ['**', '**'];
      else if (mark === 'italic') {
        const d = ALNUM.test(out.slice(-1)) ? '*' : '_';
        [open, close] = [d, d];
      } else if (mark === 'strike') [open, close] = ['~~', '~~'];
      else [open, close] = ['<u>', '</u>'];
      out += open;
      stack.push({ mark, close });
    }
    out += isCode ? codeSpan(core.replace(/\n/g, ' ')) : text(core);
    pendingWs = trail;
  }
  closeAll(new Set());
  return out + text(pendingWs);
}

/**
 * Runs → inline Markdown. `newline` is how hard breaks are written: a backslash line break
 * in paragraphs (default), `<br>` in table cells.
 */
export function serializeInline(runs: MdInline[], opts: SerializeOptions = {}, newline = '\\\n'): string {
  let out = '';
  let group: { text: string; styles?: MdStyles }[] = [];
  let groupHref: string | undefined;
  const flush = () => {
    if (!group.length) return;
    const body = serializeStyled(group, newline);
    out += groupHref ? `[${body}](${linkDest(groupHref)})` : body;
    group = [];
  };
  for (const run of normalizeRuns(runs)) {
    if (run.type === 'mention') {
      flush();
      groupHref = undefined;
      if (run.kind === 'page') {
        const href = opts.pageHref?.(run.id);
        const label = escapeText(run.label || opts.pageTitle?.(run.id) || 'Untitled');
        out += href ? `[${label}](${linkDest(href)})` : label;
      } else if (run.kind === 'user') out += escapeText(`@${run.label || 'someone'}`);
      else out += escapeText(run.id);
      continue;
    }
    const href = run.href && SAFE_URL.test(run.href) ? run.href : undefined;
    if (href !== groupHref) {
      flush();
      groupHref = href;
    }
    group.push({ text: run.text, styles: run.styles });
  }
  flush();
  return out;
}
