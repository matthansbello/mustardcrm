/**
 * Import planning (pure): files from a Markdown ZIP, a Notion export ZIP, or a single .md /
 * .csv file → a tree of pages and databases, before anything is written.
 *
 *  - Folders become nested pages; `Page.md` next to a folder `Page/` is that folder's content.
 *  - A leading `# Title` is the page title (else the file / folder name).
 *  - Notion: the 32-hex id suffix is stripped from names (`Plan 0123…cdef.md` → "Plan"),
 *    `X_all.csv` is preferred over `X.csv`, a CSV becomes a database (title = first column)
 *    whose rows take their content from the matching Markdown files in the `X/` folder
 *    (the property lines Notion writes under the title are dropped), and sub-folders of
 *    rows become the rows' sub-pages.
 *  - Children are ordered by where the parent links to them, then alphabetically.
 * Links between files and images are resolved at write time (persist.ts) via `pathKeys`.
 */
import type { PropertyValue } from '../../shared/types';
import { csvToDatabase, type CsvDatabase } from './csv';
import { fileText, ImportError, type ImportFile } from './zip';

export const IMPORT_LIMITS = {
  maxPages: 1000,
  maxRows: 10_000,
  maxRowsPerDatabase: 5000,
  maxImages: 200,
  maxImageBytes: 10 * 1024 * 1024,
};

export interface PlanRow {
  key: string;
  title: string;
  properties: Record<string, PropertyValue>;
  /** Markdown content (title and Notion property lines removed). */
  markdown: string | null;
  path: string | null;
  children: PlanNode[];
}

export interface PlanPage {
  kind: 'page';
  key: string;
  title: string;
  markdown: string | null;
  /** Source Markdown path (links and images resolve relative to it). */
  path: string | null;
  children: PlanNode[];
}

export interface PlanDatabase {
  kind: 'database';
  key: string;
  title: string;
  path: string;
  csv: CsvDatabase;
  rows: PlanRow[];
}

export type PlanNode = PlanPage | PlanDatabase;

export interface ImportPlan {
  root: PlanNode;
  /** True when several top-level items were wrapped in one page. */
  wrapped: boolean;
  notion: boolean;
  /** Archive path (md / csv / folder) → node or row key, for link resolution. */
  pathKeys: Map<string, string>;
  /** Images by archive path. */
  assets: Map<string, Uint8Array>;
  counts: { pages: number; databases: number; rows: number };
  skipped: string[];
  warnings: string[];
}

const NOTION_ID = /\s+[0-9a-f]{32}$/i;
const isMd = (p: string) => /\.(md|markdown)$/i.test(p);
const isCsv = (p: string) => /\.csv$/i.test(p);
const isImage = (p: string) => /\.(png|jpe?g|gif|webp|avif)$/i.test(p);

const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);
export const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const stripExt = (name: string) => name.replace(/\.(md|markdown|csv)$/i, '');

/** Display title for a file / folder name. */
export function cleanName(name: string): string {
  return stripExt(name).replace(/_all$/i, '').replace(NOTION_ID, '').trim() || 'Untitled';
}

/** Join and normalise a relative path against a directory; null if it escapes the archive. */
export function resolvePath(dir: string, rel: string): string | null {
  const parts = dir ? dir.split('/') : [];
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

/** Decode a Markdown link target into an archive-relative path (no anchor / query). */
export function linkPath(href: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/')) return null;
  const clean = href.replace(/[#?].*$/, '');
  if (!clean) return null;
  try {
    return decodeURIComponent(clean);
  } catch {
    return clean;
  }
}

/** Split off a leading `# Title` line. */
export function splitTitle(md: string): { title: string | null; body: string } {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const m = i < lines.length ? /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(lines[i]) : null;
  if (!m) return { title: null, body: md };
  return { title: m[1].trim(), body: lines.slice(i + 1).join('\n') };
}

/** Drop the `Property: value` lines Notion writes under a row page's title. */
export function stripPropertyLines(body: string, header: string[]): string {
  const keys = new Set(header.map((h) => h.trim().toLowerCase()));
  const lines = body.split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  let j = i;
  while (j < lines.length && lines[j].trim()) {
    const m = /^([^:]{1,100}):\s?/.exec(lines[j]);
    if (!m || !keys.has(m[1].trim().toLowerCase())) break;
    j++;
  }
  if (j === i || (j < lines.length && lines[j].trim())) return body; // not a pure property block
  return lines.slice(j).join('\n');
}

function linkTargets(md: string, dir: string): string[] {
  const out: string[] = [];
  for (const m of md.matchAll(/\]\(\s*<?([^)>\s]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const p = linkPath(m[1]);
    const resolved = p ? resolvePath(dir, p) : null;
    if (resolved) out.push(resolved);
  }
  return out;
}

interface Group {
  stem: string;
  md?: string;
  csv?: string;
  csvIsAll?: boolean;
  folder?: string;
}

class Planner {
  md = new Map<string, string>();
  csv = new Map<string, string>();
  assets = new Map<string, Uint8Array>();
  dirs = new Set<string>();
  pathKeys = new Map<string, string>();
  counts = { pages: 0, databases: 0, rows: 0 };
  warnings: string[] = [];
  notion = false;
  private seq = 0;

  constructor(files: ImportFile[], private skipped: string[]) {
    for (const f of files) {
      if (isMd(f.path)) this.md.set(f.path, fileText(f.bytes));
      else if (isCsv(f.path)) this.csv.set(f.path, fileText(f.bytes));
      else if (isImage(f.path)) {
        if (f.bytes.byteLength <= IMPORT_LIMITS.maxImageBytes) this.assets.set(f.path, f.bytes);
        else skipped.push(`${f.path} (image too large)`);
        continue;
      } else continue;
      let d = dirname(f.path);
      while (d) {
        this.dirs.add(d);
        d = dirname(d);
      }
    }
    this.notion = [...this.md.keys(), ...this.csv.keys(), ...this.dirs].some((p) => NOTION_ID.test(stripExt(basename(p)).replace(/_all$/i, '')));
  }

  key(prefix: string) {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }

  private groups(dir: string): Group[] {
    const inDir = (p: string) => dirname(p) === dir;
    const byStem = new Map<string, Group>();
    const group = (stem: string) => {
      let g = byStem.get(stem);
      if (!g) byStem.set(stem, (g = { stem }));
      return g;
    };
    for (const p of this.md.keys()) if (inDir(p)) group(stripExt(basename(p))).md = p;
    for (const p of this.csv.keys()) {
      if (!inDir(p)) continue;
      const raw = stripExt(basename(p));
      const isAll = /_all$/i.test(raw);
      const g = group(raw.replace(/_all$/i, ''));
      if (!g.csv || (isAll && !g.csvIsAll)) {
        g.csv = p;
        g.csvIsAll = isAll;
      }
    }
    for (const d of this.dirs) if (dirname(d) === dir) group(basename(d)).folder = d;
    return [...byStem.values()];
  }

  build(dir: string): PlanNode[] {
    const nodes: PlanNode[] = [];
    for (const g of this.groups(dir)) {
      if (g.csv) nodes.push(this.database(g));
      else nodes.push(this.page(g));
    }
    return nodes.sort((a, b) => a.title.localeCompare(b.title));
  }

  private bumpPages() {
    this.counts.pages += 1;
    if (this.counts.pages > IMPORT_LIMITS.maxPages) {
      throw new ImportError(`This import has more than ${IMPORT_LIMITS.maxPages} pages. Split it into smaller archives.`, 'too_many_pages', 413);
    }
  }

  private page(g: Group): PlanPage {
    this.bumpPages();
    const key = this.key('p');
    let title = cleanName(g.stem);
    let markdown: string | null = null;
    if (g.md) {
      const split = splitTitle(this.md.get(g.md) || '');
      title = split.title || title;
      markdown = split.body;
      this.pathKeys.set(g.md, key);
    }
    if (g.folder) this.pathKeys.set(g.folder, key);
    const children = g.folder ? this.build(g.folder) : [];
    if (markdown && g.md) order(children, linkTargets(markdown, dirname(g.md)), this.pathKeys);
    return { kind: 'page', key, title: title.slice(0, 2000), markdown, path: g.md ?? null, children };
  }

  private database(g: Group): PlanDatabase {
    this.bumpPages();
    this.counts.databases += 1;
    const key = this.key('d');
    const csvPath = g.csv!;
    let csv: CsvDatabase;
    try {
      csv = csvToDatabase(this.csv.get(csvPath) || '', { titleColumn: this.notion ? 0 : undefined, maxRows: IMPORT_LIMITS.maxRowsPerDatabase });
    } catch (err) {
      throw new ImportError(`${basename(csvPath)} ${err instanceof Error ? err.message : 'could not be read'}.`, 'bad_csv', 413);
    }
    this.pathKeys.set(csvPath, key);
    // Notion writes both X.csv and X_all.csv: either path links to this database.
    const sibling = csvPath.replace(/(_all)?\.csv$/i, (m) => (/_all/i.test(m) ? '.csv' : '_all.csv'));
    if (this.csv.has(sibling)) this.pathKeys.set(sibling, key);
    if (g.md) this.pathKeys.set(g.md, key);

    const rows: PlanRow[] = csv.rows.map((r) => ({ key: this.key('r'), title: r.title, properties: r.properties, markdown: null, path: null, children: [] }));

    if (g.folder) {
      this.pathKeys.set(g.folder, key);
      const inner = this.groups(g.folder);
      // Row pages by title (their `# Title`, else the file name), in file order.
      const candidates = new Map<string, Group[]>();
      const titleOf = new Map<Group, string>();
      for (const ig of inner) {
        if (ig.csv) continue;
        const t = (ig.md ? splitTitle(this.md.get(ig.md) || '').title : null) || cleanName(ig.stem);
        titleOf.set(ig, t);
        const k = t.trim().toLowerCase();
        candidates.set(k, [...(candidates.get(k) || []), ig]);
      }
      const used = new Set<Group>();
      const attach = (row: PlanRow, ig: Group) => {
        used.add(ig);
        if (ig.md) {
          const body = splitTitle(this.md.get(ig.md) || '').body;
          const md = stripPropertyLines(body, csv.header);
          row.markdown = md.trim() ? md : null;
          row.path = ig.md;
          this.pathKeys.set(ig.md, row.key);
        }
        if (ig.folder) {
          this.pathKeys.set(ig.folder, row.key);
          row.children = this.build(ig.folder);
        }
      };
      for (const row of rows) {
        const list = candidates.get(row.title.trim().toLowerCase());
        const ig = list?.find((x) => !used.has(x));
        if (ig) attach(row, ig);
      }
      // Pages in the folder without a CSV row become extra rows.
      for (const ig of inner) {
        if (ig.csv) {
          this.warnings.push(`${basename(ig.csv)} inside a database folder was skipped.`);
          continue;
        }
        if (used.has(ig)) continue;
        const row: PlanRow = { key: this.key('r'), title: titleOf.get(ig) || cleanName(ig.stem), properties: {}, markdown: null, path: null, children: [] };
        attach(row, ig);
        rows.push(row);
      }
    }
    this.counts.rows += rows.length;
    if (this.counts.rows > IMPORT_LIMITS.maxRows) {
      throw new ImportError(`This import has more than ${IMPORT_LIMITS.maxRows} database rows. Split it into smaller archives.`, 'too_many_rows', 413);
    }
    return { kind: 'database', key, title: cleanName(g.stem).slice(0, 200), path: csvPath, csv, rows };
  }
}

/** Order nodes by the first position the parent links to them (others keep their order). */
function order(nodes: PlanNode[], targets: string[], pathKeys: Map<string, string>) {
  const rank = new Map<string, number>();
  targets.forEach((t, i) => {
    const key = pathKeys.get(t) ?? pathKeys.get(`${t}.md`);
    if (key && !rank.has(key)) rank.set(key, i);
  });
  const original = new Map(nodes.map((n, i) => [n.key, i] as const));
  nodes.sort((a, b) => (rank.get(a.key) ?? 1e9 + original.get(a.key)!) - (rank.get(b.key) ?? 1e9 + original.get(b.key)!));
}

/** Build the import plan. `sourceName` is the uploaded file's name (wrapper page title). */
export function planImport(files: ImportFile[], sourceName: string, skipped: string[] = []): ImportPlan {
  const planner = new Planner(files, skipped);
  if (!planner.md.size && !planner.csv.size) {
    throw new ImportError('There are no Markdown (.md) or CSV files to import in that upload.', 'nothing_to_import');
  }
  const top = planner.build('');
  let root: PlanNode;
  let wrapped = false;
  if (top.length === 1) root = top[0];
  else {
    wrapped = true;
    const base = cleanName(basename(sourceName).replace(/\.zip$/i, ''));
    const title = planner.notion && /^export[-_ ]/i.test(base) ? 'Notion import' : base || 'Import';
    root = { kind: 'page', key: planner.key('p'), title, markdown: null, path: null, children: top };
    planner.counts.pages += 1;
  }
  return {
    root,
    wrapped,
    notion: planner.notion,
    pathKeys: planner.pathKeys,
    assets: planner.assets,
    counts: planner.counts,
    skipped,
    warnings: planner.warnings,
  };
}

/** Every Markdown content job in the plan: page / row key + source path + Markdown. */
export function contentJobs(plan: ImportPlan): { key: string; path: string | null; markdown: string }[] {
  const out: { key: string; path: string | null; markdown: string }[] = [];
  const walk = (node: PlanNode) => {
    if (node.kind === 'page') {
      if (node.markdown?.trim()) out.push({ key: node.key, path: node.path, markdown: node.markdown });
      node.children.forEach(walk);
    } else {
      for (const row of node.rows) {
        if (row.markdown?.trim()) out.push({ key: row.key, path: row.path, markdown: row.markdown });
        row.children.forEach(walk);
      }
    }
  };
  walk(plan.root);
  return out;
}
