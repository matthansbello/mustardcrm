import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { blocksToMarkdown } from '../../shared/markdown';
import type { PropertyDef, RowRecord } from '../../shared/types';
import { jobBlocks } from '../import/convert';
import { csvToDatabase, parseCsv, rowsToDataCsv } from '../import/csv';
import { contentJobs, planImport, stripPropertyLines, type PlanDatabase, type PlanPage } from '../import/plan';
import { readZip, safeEntryPath } from '../import/zip';

const ID1 = '0123456789abcdef0123456789abcdef';
const ID2 = 'fedcba9876543210fedcba9876543210';
const ID3 = 'aaaaaaaaaaaaaaaabbbbbbbbbbbbbbbb';
const ID4 = 'cccccccccccccccc0000000000000000';

function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])));
}

// ---------------------------------------------------------------------------
// CSV round trip
// ---------------------------------------------------------------------------

const CSV_FIXTURE = [
  'Name,Status,Points,Due,Done,Tags,Email,Notes',
  'Write brief,Doing,3,2026-01-05,Yes,"design, research",ada@example.com,"Line with, comma"',
  'Review copy,Done,-2,2026-01-07,No,research,bola@example.com,"Quoted ""text"""',
  'Ship v1,Doing,5.5,2026-02-01 → 2026-02-03,Yes,"design, launch",chi@example.com,=SUM(A1)',
  'Retro,Done,0,,No,launch,,',
].join('\r\n');

function toRecords(db: ReturnType<typeof csvToDatabase>): RowRecord[] {
  return db.rows.map((r, i) => ({ id: `r${i}`, title: r.title, properties: r.properties, createdAt: '', createdBy: '', lastEditedAt: '', lastEditedBy: '', sortKey: `a${i}` }));
}

describe('CSV round trip', () => {
  it('CSV → typed rows → CSV keeps every value', () => {
    const db = csvToDatabase(CSV_FIXTURE);
    const types = Object.fromEntries(db.columns.map((c) => [c.name, c.type]));
    expect(types).toMatchObject({ Name: 'title', Status: 'select', Points: 'number', Due: 'date', Done: 'checkbox', Tags: 'multi_select', Email: 'email', Notes: 'text' });
    const csv = rowsToDataCsv(toRecords(db), db.schema.properties, db.schema.propertyOrder, { timezone: 'Africa/Lagos' });
    // The formula guard (') is added on export and stripped on import: compare parsed cells.
    expect(parseCsv(csv)).toEqual(parseCsv(CSV_FIXTURE));
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain(',-2,'); // negative numbers aren't treated as formulas
  });

  it('a second round trip is identical text', () => {
    const once = csvToDatabase(CSV_FIXTURE);
    const csv1 = rowsToDataCsv(toRecords(once), once.schema.properties, once.schema.propertyOrder, { timezone: 'Africa/Lagos' });
    const twice = csvToDatabase(csv1);
    const csv2 = rowsToDataCsv(toRecords(twice), twice.schema.properties, twice.schema.propertyOrder, { timezone: 'Africa/Lagos' });
    expect(csv2).toBe(csv1);
  });

  it('dates with a range survive', () => {
    const db = csvToDatabase(CSV_FIXTURE);
    const due = Object.values(db.schema.properties).find((p: PropertyDef) => p.name === 'Due')!;
    expect(due.type).toBe('date');
    expect(db.rows[2].properties[due.id]).toEqual({ start: '2026-02-01', end: '2026-02-03' });
  });

  it('forces the first column as the title for Notion CSVs', () => {
    const db = csvToDatabase('Priority,Title\nHigh,Alpha\nLow,Beta\nHigh,Gamma\nLow,Delta', { titleColumn: 0 });
    expect(db.columns[0].type).toBe('title');
    expect(db.columns[1].type).not.toBe('title');
    expect(db.rows.map((r) => r.title)).toEqual(['High', 'Low', 'High', 'Low']);
  });
});

// ---------------------------------------------------------------------------
// ZIP safety
// ---------------------------------------------------------------------------

describe('readZip', () => {
  it('rejects path traversal and absolute paths', () => {
    expect(() => safeEntryPath('../evil.md')).toThrow(/Unsafe path/);
    expect(() => safeEntryPath('a/../../evil.md')).toThrow(/Unsafe path/);
    expect(() => safeEntryPath('/etc/passwd')).toThrow(/Unsafe path/);
    expect(() => safeEntryPath('C:\\x.md')).toThrow(/Unsafe path/);
    expect(safeEntryPath('a\\b.md')).toBe('a/b.md');
    expect(safeEntryPath('__MACOSX/._a.md')).toBeNull();
    expect(safeEntryPath('dir/')).toBeNull();
  });

  it('enforces entry count and expanded size limits (zip bombs)', () => {
    const many = zip(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}.md`, `# ${i}`])));
    expect(() => readZip(many, { maxArchiveBytes: 1e9, maxEntries: 10, maxTotalBytes: 1e9, maxFileBytes: 1e9 })).toThrow(/more than 10 files/);
    const bomb = zip({ 'big.md': 'a'.repeat(2_000_000) });
    expect(bomb.byteLength).toBeLessThan(50_000);
    expect(() => readZip(bomb, { maxArchiveBytes: 1e9, maxEntries: 10, maxTotalBytes: 1_000_000, maxFileBytes: 5_000_000 })).toThrow(/expands to more than/);
    const { files, skipped } = readZip(bomb, { maxArchiveBytes: 1e9, maxEntries: 10, maxTotalBytes: 1e9, maxFileBytes: 1_000_000 });
    expect(files).toEqual([]);
    expect(skipped).toEqual(['big.md (too large)']);
  });

  it('skips unsupported files and opens nested part ZIPs', () => {
    const inner = zip({ 'Page.md': '# Page' });
    const { files, skipped } = readZip(zip({ 'Export-1-Part-1.zip': inner, 'run.exe': 'x' }));
    expect(files.map((f) => f.path)).toEqual(['Page.md']);
    expect(skipped).toEqual(['run.exe']);
  });
});

// ---------------------------------------------------------------------------
// Notion export
// ---------------------------------------------------------------------------

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function notionExport() {
  return zip({
    [`Team Wiki ${ID1}.md`]: [
      '# Team Wiki',
      '',
      `Welcome! See [Tasks](Team%20Wiki%20${ID1}/Tasks%20${ID2}.csv) and [Onboarding](Team%20Wiki%20${ID1}/Onboarding%20${ID3}.md).`,
      '',
      `[Onboarding](Team%20Wiki%20${ID1}/Onboarding%20${ID3}.md)`,
      '',
      `![Logo](Team%20Wiki%20${ID1}/logo.png)`,
    ].join('\n'),
    [`Team Wiki ${ID1}/Onboarding ${ID3}.md`]: '# Onboarding\n\n- [ ] Get a laptop\n- [x] Sign contract\n\nBack to [the wiki](../Team%20Wiki%20' + ID1 + '.md).',
    [`Team Wiki ${ID1}/logo.png`]: PNG,
    [`Team Wiki ${ID1}/Tasks ${ID2}.csv`]: 'Name,Status\nWrite brief,Doing\nShip,Done\nPlan,Doing\nRetro,Done',
    [`Team Wiki ${ID1}/Tasks ${ID2}_all.csv`]: 'Name,Status,Points\nWrite brief,Doing,3\nShip,Done,5\nPlan,Doing,1\nRetro,Done,2',
    [`Team Wiki ${ID1}/Tasks ${ID2}/Write brief ${ID4}.md`]: '# Write brief\n\nStatus: Doing\nPoints: 3\n\nThe **brief** body.',
    [`Team Wiki ${ID1}/Tasks ${ID2}/Write brief ${ID4}/Notes ${ID1}.md`]: '# Notes\n\nSub-page of a row.',
  });
}

describe('Notion import plan', () => {
  it('builds the page tree with stripped ids, typed databases and row content', () => {
    const { files, skipped } = readZip(notionExport());
    const plan = planImport(files, 'Export-123.zip', skipped);
    expect(plan.notion).toBe(true);
    expect(plan.wrapped).toBe(false);
    const root = plan.root as PlanPage;
    expect(root.title).toBe('Team Wiki');
    // Ordered by where the wiki links to them: Tasks first, then Onboarding.
    expect(root.children.map((c) => c.title)).toEqual(['Tasks', 'Onboarding']);
    const tasks = root.children[0] as PlanDatabase;
    expect(tasks.kind).toBe('database');
    expect(tasks.csv.header).toEqual(['Name', 'Status', 'Points']); // _all.csv preferred
    expect(tasks.csv.columns.map((c) => c.type)).toEqual(['title', 'select', 'number']);
    expect(tasks.rows.map((r) => r.title)).toEqual(['Write brief', 'Ship', 'Plan', 'Retro']);
    const brief = tasks.rows[0];
    expect(brief.markdown?.trim()).toBe('The **brief** body.'); // property lines dropped
    expect(brief.children.map((c) => c.title)).toEqual(['Notes']);
    expect(plan.counts).toEqual({ pages: 4, databases: 1, rows: 4 });
    expect(contentJobs(plan).map((j) => j.key).length).toBe(4);
  });

  it('rewrites links between files to page links and mentions, and images to uploaded URLs', () => {
    const { files } = readZip(notionExport());
    const plan = planImport(files, 'Export-123.zip');
    const ids = new Map<string, string>();
    let n = 0;
    const assign = (key: string) => ids.set(key, `id${++n}`);
    for (const key of new Set(plan.pathKeys.values())) assign(key);
    const root = plan.root as PlanPage;
    const blocks = jobBlocks(plan, { path: root.path, markdown: root.markdown! }, ids, (p) => (p.endsWith('logo.png') ? 'https://storage/logo.png' : null));
    const tasksId = ids.get(root.children[0].key)!;
    const onboardingId = ids.get(root.children[1].key)!;
    expect(blocks[0].content).toEqual([
      { type: 'text', text: 'Welcome! See ' },
      { type: 'mention', kind: 'page', id: tasksId, label: 'Tasks' },
      { type: 'text', text: ' and ' },
      { type: 'mention', kind: 'page', id: onboardingId, label: 'Onboarding' },
      { type: 'text', text: '.' },
    ]);
    expect(blocks[1]).toEqual({ type: 'pageLink', props: { pageId: onboardingId } });
    expect(blocks[2]).toEqual({ type: 'image', props: { url: 'https://storage/logo.png', caption: 'Logo' } });

    const onboarding = root.children[1] as PlanPage;
    const ob = jobBlocks(plan, { path: onboarding.path, markdown: onboarding.markdown! }, ids, () => null);
    expect(ob.map((b) => b.type)).toEqual(['checkListItem', 'checkListItem', 'paragraph']);
    expect(ob[2].content?.[1]).toEqual({ type: 'mention', kind: 'page', id: ids.get(root.key), label: 'the wiki' });
  });

  it('strips only a pure block of property lines', () => {
    expect(stripPropertyLines('\nStatus: Done\n\nBody', ['Name', 'Status'])).toBe('\nBody');
    expect(stripPropertyLines('\nNote: not a property\n\nBody', ['Name', 'Status'])).toBe('\nNote: not a property\n\nBody');
  });
});

describe('Markdown ZIP import plan', () => {
  it('folders become pages, Page.md merges with folder Page/, several roots get a wrapper', () => {
    const { files } = readZip(
      zip({
        'Docs/Guide.md': '# The Guide\n\nSee [setup](Guide/Setup.md).',
        'Docs/Guide/Setup.md': 'Install things.',
        'Docs/Empty folder/Note.md': 'A note',
        'Readme.md': 'Top level',
      })
    );
    const plan = planImport(files, 'my-notes.zip');
    expect(plan.wrapped).toBe(true);
    const root = plan.root as PlanPage;
    expect(root.title).toBe('my-notes');
    expect(root.children.map((c) => c.title)).toEqual(['Docs', 'Readme']);
    const docs = root.children[0] as PlanPage;
    expect(docs.markdown).toBeNull();
    expect(docs.children.map((c) => c.title)).toEqual(['Empty folder', 'The Guide']);
    const guide = docs.children[1] as PlanPage;
    expect(guide.children.map((c) => c.title)).toEqual(['Setup']);
    const ids = new Map([...new Set(plan.pathKeys.values())].map((k, i) => [k, `p${i}`] as const));
    const md = blocksToMarkdown(jobBlocks(plan, { path: guide.path, markdown: guide.markdown! }, ids, () => null), { pageHref: (id) => `/p/${id}` });
    expect(md).toBe(`See [Setup](/p/${ids.get(guide.children[0].key)}).`.replace('[Setup]', '[setup]'));
  });

  it('imports a single CSV as a database', () => {
    const plan = planImport([{ path: 'Contacts.csv', bytes: strToU8('Name,Email\nAda,ada@x.io\nBola,bola@x.io') }], 'Contacts.csv');
    expect(plan.root.kind).toBe('database');
    expect((plan.root as PlanDatabase).rows).toHaveLength(2);
  });
});
