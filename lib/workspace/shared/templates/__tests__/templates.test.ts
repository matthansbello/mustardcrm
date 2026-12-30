import { describe, expect, it } from 'vitest';
import type { PropertyDef } from '../../types';
import { addDays, dayInZone, resolveTplDate } from '../dates';
import { TEMPLATE_SUMMARIES, TEMPLATES, getTemplate, templatePreview, validateTemplate } from '../index';
import { installTemplateSchema } from '../schema';
import { resolveTemplate, type ResolvedDatabase, type ResolveInput } from '../resolve';
import type { TemplateDefinition } from '../types';
import { templateDatabases, templatePages } from '../walk';

const NOW = new Date('2026-12-30T09:00:00Z'); // a Wednesday

function idsFor(def: TemplateDefinition): Pick<ResolveInput, 'pageIds' | 'databaseIds'> {
  const pageIds: Record<string, string> = {};
  const databaseIds: Record<string, string> = {};
  for (const p of templatePages(def)) pageIds[p.key] = `page_${p.key}`;
  for (const d of templateDatabases(def)) {
    databaseIds[d.key] = `db_${d.key}`;
    if (!d.inline) pageIds[d.key] = `page_${d.key}`;
  }
  return { pageIds, databaseIds };
}

function resolve(def: TemplateDefinition) {
  return resolveTemplate(def, { ...idsFor(def), uid: 'user1', now: NOW, timezone: 'Africa/Lagos' });
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const propByName = (db: ResolvedDatabase, name: string): PropertyDef => {
  const p = Object.values(db.properties).find((x) => x.name === name);
  if (!p) throw new Error(`no property ${name}`);
  return p;
};

describe('template definitions', () => {
  it('has the seven PRD templates with unique ids', () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(['projects-tasks', 'sprints', 'meeting-notes', 'docs-wiki', 'content-calendar', 'cohort-tracker', 'okrs']);
    expect(new Set(TEMPLATE_SUMMARIES.map((s) => s.id)).size).toBe(TEMPLATES.length);
    expect(getTemplate('okrs')?.name).toBe('OKRs');
    expect(getTemplate('nope')).toBeUndefined();
  });

  it.each(TEMPLATES.map((t) => [t.id, t] as const))('%s validates', (_id, def) => {
    expect(validateTemplate(def)).toEqual([]);
  });

  it.each(TEMPLATES.map((t) => [t.id, t] as const))('%s is JSON-serialisable', (_id, def) => {
    expect(clone(def)).toEqual(def);
  });

  it.each(TEMPLATES.map((t) => [t.id, t] as const))('%s resolves without dangling references', (_id, def) => {
    const out = resolve(def);
    const dbIds = new Set(out.databases.map((d) => d.id));
    const rowIds = new Map(out.databases.map((d) => [d.id, new Set(d.rows.map((r) => r.id))] as const));
    for (const d of out.databases) {
      expect(d.views.length).toBeGreaterThan(0);
      for (const p of Object.values(d.properties)) {
        if (p.type === 'relation') {
          expect(dbIds.has(p.targetDatabaseId)).toBe(true);
          if (p.twoWay) {
            const target = out.databases.find((x) => x.id === p.targetDatabaseId)!;
            const back = target.properties[p.reversePropertyId!];
            expect(back).toMatchObject({ type: 'relation', targetDatabaseId: d.id, reversePropertyId: p.id });
          }
          // Every stored relation value points at a real row of the target database.
          for (const r of d.rows) for (const id of (r.properties[p.id] as string[] | undefined) ?? []) expect(rowIds.get(p.targetDatabaseId)!.has(id)).toBe(true);
        }
        if (p.type === 'rollup') {
          const rel = d.properties[p.relationPropertyId];
          expect(rel?.type).toBe('relation');
          const target = out.databases.find((x) => rel?.type === 'relation' && x.id === rel.targetDatabaseId)!;
          expect(target.properties[p.targetPropertyId]).toBeDefined();
        }
      }
      for (const v of d.views) {
        for (const id of v.visibleProperties) expect(d.properties[id]).toBeDefined();
        if (v.groupBy) expect(d.properties[v.groupBy.propertyId]).toBeDefined();
        for (const s of v.sorts) expect(d.properties[s.propertyId]).toBeDefined();
      }
      // Rows only use known property ids.
      for (const r of [...d.rows, ...d.templates]) for (const id of Object.keys(r.properties)) expect(d.properties[id]).toBeDefined();
    }
    // All page content references point at created things.
    const pageIds = new Set(Object.values(idsFor(def).pageIds));
    const walk = (blocks: { type: string; databaseId?: string; pageId?: string; children?: unknown[] }[]) => {
      for (const b of blocks) {
        if (b.type === 'database') expect(dbIds.has(b.databaseId!)).toBe(true);
        if (b.type === 'pageLink') expect(pageIds.has(b.pageId!)).toBe(true);
        if (b.children) walk(b.children as typeof blocks);
      }
    };
    for (const c of out.pageContents) walk(c.blocks as Parameters<typeof walk>[0]);
  });

  it.each(TEMPLATES.map((t) => [t.id, t] as const))('%s preview lists what gets created', (_id, def) => {
    const preview = templatePreview(def);
    expect(preview.totals.pages).toBe(templatePages(def).length);
    expect(preview.totals.databases).toBe(templateDatabases(def).length);
    for (const d of preview.databases) expect(d.properties[0].type).toBe('Title');
  });
});

describe('resolveTemplate', () => {
  const def = getTemplate('projects-tasks')!;
  const out = resolve(def);
  const projects = out.databases.find((d) => d.key === 'projects')!;
  const tasks = out.databases.find((d) => d.key === 'tasks')!;

  it('fills both sides of two-way relations', () => {
    const projectRel = propByName(tasks, 'Project');
    const tasksRel = propByName(projects, 'Tasks');
    const website = projects.rows.find((r) => r.key === 'website')!;
    const websiteTasks = tasks.rows.filter((r) => (r.properties[projectRel.id] as string[] | undefined)?.includes(website.id));
    expect(websiteTasks.length).toBe(7);
    expect([...(website.properties[tasksRel.id] as string[])].sort()).toEqual(websiteTasks.map((r) => r.id).sort());
  });

  it('wires sub-items and dependencies as self-relations', () => {
    expect(tasks.subItems).not.toBeNull();
    expect(tasks.dependencies).not.toBeNull();
    const { parentPropertyId, childrenPropertyId } = tasks.subItems!;
    expect(tasks.properties[parentPropertyId]).toMatchObject({ type: 'relation', targetDatabaseId: tasks.id, limit: 1, reversePropertyId: childrenPropertyId });
    const copy = tasks.rows.find((r) => r.key === 'copy')!;
    const children = tasks.rows.filter((r) => (r.properties[parentPropertyId] as string[] | undefined)?.[0] === copy.id);
    expect(children.map((c) => c.key).sort()).toEqual(['copyHome', 'copyServices']);
    expect([...(copy.properties[childrenPropertyId] as string[])].sort()).toEqual(children.map((c) => c.id).sort());

    const { blockedByPropertyId, blockingPropertyId } = tasks.dependencies!;
    const sitemap = tasks.rows.find((r) => r.key === 'sitemap')!;
    const blocked = tasks.rows.filter((r) => (r.properties[blockedByPropertyId] as string[] | undefined)?.includes(sitemap.id));
    expect(blocked.map((r) => r.key).sort()).toEqual(['copy', 'design']);
    expect((sitemap.properties[blockingPropertyId] as string[]).length).toBe(2);
  });

  it('maps option keys, person "me" and relative dates', () => {
    const status = propByName(tasks, 'Status');
    if (status.type !== 'status') throw new Error('status');
    const done = status.groups.complete[0];
    const sitemap = tasks.rows.find((r) => r.key === 'sitemap')!;
    expect(sitemap.properties[status.id]).toBe(done.id);
    expect(sitemap.properties[propByName(tasks, 'Due date').id]).toEqual({ start: '2026-12-18', end: '2026-12-20' });
    const website = projects.rows.find((r) => r.key === 'website')!;
    expect(website.properties[propByName(projects, 'Owner').id]).toEqual(['user1']);
    expect(website.title).toBe('Website relaunch');
    expect(website.properties.title).toBeUndefined();
  });

  it('numbers rows and keeps templates out of relations', () => {
    expect(tasks.rows.map((r) => r.rowNumber)).toEqual(tasks.rows.map((_, i) => i + 1));
    expect(tasks.templates.every((t) => t.isTemplate && t.rowNumber === undefined)).toBe(true);
    expect(tasks.defaultTemplateId).toBe(tasks.templates[0].id);
  });

  it('resolves view settings to property and option ids', () => {
    const board = tasks.views.find((v) => v.type === 'board')!;
    expect(board.groupBy?.propertyId).toBe(propByName(tasks, 'Status').id);
    const timeline = tasks.views.find((v) => v.type === 'timeline')!;
    expect(timeline.timeline).toMatchObject({ startPropertyId: propByName(tasks, 'Due date').id, showDependencies: true });
    const active = projects.views.find((v) => v.name === 'Active')!;
    expect(active.filter?.children[0]).toMatchObject({ kind: 'condition', operator: 'status_group_is', value: ['inProgress'] });
    const docs = resolve(getTemplate('docs-wiki')!).databases[0];
    const attention = docs.views.find((v) => v.name === 'Needs attention')!;
    const docStatus = propByName(docs, 'Status');
    if (docStatus.type !== 'status') throw new Error('status');
    const ids = (attention.filter!.children[0] as { value: string[] }).value;
    expect(ids).toHaveLength(3);
    for (const id of ids) expect([...docStatus.groups.todo, ...docStatus.groups.inProgress].some((o) => o.id === id)).toBe(true);
  });

  it('embeds inline databases in their host page', () => {
    const meeting = resolve(getTemplate('meeting-notes')!);
    const home = meeting.pageContents.find((c) => c.pageId === 'page_home')!;
    expect(home.blocks.filter((b) => b.type === 'database')).toEqual([{ type: 'database', databaseId: 'db_meetings' }]);
  });

  it('schedules the weekly meeting template for the next Monday 10:00 in the workspace timezone', () => {
    const meetings = resolve(getTemplate('meeting-notes')!).databases[0];
    const weekly = meetings.templates.find((t) => t.key === 'weekly')!;
    expect(weekly.recurrence).toMatchObject({ frequency: 'weekly', weekdays: [1], time: '10:00', timezone: 'Africa/Lagos', enabled: true });
    // 2027-01-04 is a Monday; Lagos is UTC+1.
    expect(weekly.recurrence?.nextRunAt).toBe('2027-01-04T09:00:00.000Z');
    expect(meetings.defaultTemplateId).toBe(weekly.id);
  });

  it('fills the cohort tracker attendance relations from both directions', () => {
    const cohort = resolve(getTemplate('cohort-tracker')!);
    const learners = cohort.databases.find((d) => d.key === 'learners')!;
    const attendanceRel = propByName(learners, 'Attendance');
    const amara = learners.rows.find((r) => r.key === 'amara')!;
    expect((amara.properties[attendanceRel.id] as string[]).length).toBe(3);
    const form = learners.views.find((v) => v.type === 'form')!;
    expect(form.form?.fields[0]).toMatchObject({ propertyId: 'title', required: true });
    expect(form.form?.isPublic).toBe(false);
  });
});

describe('validateTemplate catches broken definitions', () => {
  const base = () => clone(getTemplate('projects-tasks')!);
  const tasksOf = (def: TemplateDefinition) => templateDatabases(def).find((d) => d.key === 'tasks')!;
  const projectsOf = (def: TemplateDefinition) => templateDatabases(def).find((d) => d.key === 'projects')!;

  it('unknown relation target and mismatched reverse', () => {
    const def = base();
    const rel = tasksOf(def).properties.find((p) => p.key === 'project')!;
    if (rel.type !== 'relation') throw new Error();
    rel.reverse = 'summary';
    expect(validateTemplate(def).join('\n')).toMatch(/reverse projects\.summary must be a relation back/);
    rel.target = 'missing';
    expect(validateTemplate(def).join('\n')).toMatch(/unknown database "missing"/);
  });

  it('rollup pointing at the wrong database or an incompatible property', () => {
    const def = base();
    const rollup = projectsOf(def).properties.find((p) => p.key === 'progress')!;
    if (rollup.type !== 'rollup') throw new Error();
    rollup.target = 'nope';
    expect(validateTemplate(def).join('\n')).toMatch(/rollup target "nope" not found in tasks/);
    rollup.target = 'priority';
    expect(validateTemplate(def).join('\n')).toMatch(/percent_complete doesn't fit a select target/);
    rollup.relation = 'summary';
    expect(validateTemplate(def).join('\n')).toMatch(/is not a relation/);
  });

  it('row values with unknown options, rows or properties', () => {
    const def = base();
    const rows = tasksOf(def).rows!;
    rows[0].values = { ...rows[0].values, status: 'bogus', project: ['ghost'], nope: 1 };
    const errors = validateTemplate(def).join('\n');
    expect(errors).toMatch(/unknown option "bogus"/);
    expect(errors).toMatch(/unknown row "ghost" in projects/);
    expect(errors).toMatch(/unknown property "nope"/);
  });

  it('relation limits after mirroring', () => {
    const def = base();
    // A task listed under two projects (limit 1 on Task → Project), set from the project side.
    projectsOf(def).rows!.find((r) => r.key === 'cohort')!.values!.tasks = ['sitemap'];
    expect(validateTemplate(def).join('\n')).toMatch(/row "sitemap" has 2 values in "project" \(limit 1\)/);
  });

  it('sub-items without a limit-1 parent, and broken view references', () => {
    const def = base();
    const tasks = tasksOf(def);
    const parent = tasks.properties.find((p) => p.key === 'parent')!;
    if (parent.type !== 'relation') throw new Error();
    delete parent.limit;
    tasks.views.push({ name: 'Broken', type: 'calendar' });
    tasks.views.push({ name: 'Board', type: 'board', groupBy: 'nope' });
    const errors = validateTemplate(def).join('\n');
    expect(errors).toMatch(/sub-items "parent" must have limit 1/);
    expect(errors).toMatch(/calendar view needs its calendar settings/);
    expect(errors).toMatch(/groupBy references unknown property "nope"/);
  });

  it('content blocks referencing unknown pages and databases', () => {
    const def = base();
    def.root.content = [...(def.root.content ?? []), { type: 'database', database: 'ghost' }, { type: 'pageLink', page: 'nowhere' }];
    const errors = validateTemplate(def).join('\n');
    expect(errors).toMatch(/unknown database "ghost"/);
    expect(errors).toMatch(/unknown page "nowhere"/);
  });

  it('duplicate keys and bad recurrence', () => {
    const def = clone(getTemplate('meeting-notes')!);
    const meetings = templateDatabases(def)[0];
    meetings.properties.push({ key: 'type', name: 'Type again', type: 'text' });
    meetings.rowTemplates![0].recurrence = { frequency: 'weekly', interval: 0, weekdays: [], time: '25:00', enabled: true };
    const errors = validateTemplate(def).join('\n');
    expect(errors).toMatch(/duplicate property key "type"/);
    expect(errors).toMatch(/interval must be ≥ 1/);
    expect(errors).toMatch(/time must be HH:mm/);
    expect(errors).toMatch(/weekly recurrence needs weekdays/);
  });
});

describe('template dates', () => {
  it('computes the install day in the workspace timezone', () => {
    expect(dayInZone(new Date('2026-12-30T23:30:00Z'), 'Africa/Lagos')).toBe('2026-12-31');
    expect(dayInZone(new Date('2026-12-30T23:30:00Z'), 'UTC')).toBe('2026-12-30');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('resolves relative sample dates and times', () => {
    expect(resolveTplDate({ offsetDays: -2 }, '2026-12-30')).toEqual({ start: '2026-12-28', end: null });
    expect(resolveTplDate({ offsetDays: 1, endOffsetDays: 4 }, '2026-12-30')).toEqual({ start: '2026-12-31', end: '2027-01-03' });
    expect(resolveTplDate({ offsetDays: 0, time: '18:00' }, '2026-12-30')).toEqual({ start: '2026-12-30T18:00', end: null });
  });
});

describe('installTemplateSchema', () => {
  it('accepts teamspace, private and page parents but not databases', () => {
    expect(installTemplateSchema.parse({ templateId: 'okrs', parent: { type: 'private' } }).templateId).toBe('okrs');
    expect(installTemplateSchema.safeParse({ templateId: 'okrs', parent: { type: 'teamspace', id: 'abc' } }).success).toBe(true);
    expect(installTemplateSchema.safeParse({ templateId: 'okrs', parent: { type: 'database', id: 'abc' } }).success).toBe(false);
    expect(installTemplateSchema.safeParse({ templateId: 'Bad Id', parent: { type: 'private' } }).success).toBe(false);
  });
});
