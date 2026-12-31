import { describe, expect, it } from 'vitest';
import { AI_SYSTEM_GUARD } from '@/lib/workspace/core/ai';
import { smartSearchOutputSchema, smartSearchPrompt, toSmartSearchResult, type SearchableDatabase } from '@/lib/workspace/core/ai/smartSearch';
import { buildUsageReport, previousMonths } from '@/lib/workspace/core/ai/usageReport';
import { makeContext, runQuery } from '@/lib/workspace/shared/query';
import type { PropertyDef, RowRecord } from '@/lib/workspace/shared/types';

const props: Record<string, PropertyDef> = {
  title: { id: 'title', name: 'Task', type: 'title' },
  assignee: { id: 'assignee', name: 'Assignee', type: 'person', allowMultiple: true },
  due: { id: 'due', name: 'Due', type: 'date', includeTime: false, dateFormat: 'short' },
  status: {
    id: 'status',
    name: 'Status',
    type: 'status',
    groups: { todo: [{ id: 's1', name: 'Not started', color: 'gray' }], inProgress: [{ id: 's2', name: 'In progress', color: 'blue' }], complete: [{ id: 's3', name: 'Done', color: 'green' }] },
  },
  priority: { id: 'priority', name: 'Priority', type: 'select', options: [{ id: 'p1', name: 'High', color: 'red' }, { id: 'p2', name: 'Low', color: 'gray' }] },
  points: { id: 'points', name: 'Points', type: 'number', format: 'number' } as PropertyDef,
  done: { id: 'done', name: 'Done?', type: 'checkbox' },
  f: { id: 'f', name: 'Secret formula', type: 'formula', expression: 'x' } as PropertyDef,
};
const tasks: SearchableDatabase = { id: 'db1', title: 'Tasks', properties: props, propertyOrder: Object.keys(props) };
const other: SearchableDatabase = { id: 'db2', title: 'Contacts', properties: { title: { id: 'title', name: 'Name', type: 'title' } }, propertyOrder: ['title'] };
const members = [{ uid: 'u2', displayName: 'Ada Obi', email: 'ada@example.com' }];
const ctx = { uid: 'me1', members };

const out = (o: unknown) => smartSearchOutputSchema.parse(o);

describe('smart search prompt', () => {
  it('sends schemas only, as data, with the date context', () => {
    const p = smartSearchPrompt('tasks assigned to me due this week', [tasks, other], new Date('2026-12-30T10:00:00Z'), 'Africa/Lagos');
    expect(p.system).toContain(AI_SYSTEM_GUARD);
    expect(p.system).toContain('2026-12-30 (Wednesday)');
    expect(p.message).toMatch(/<data label="schemas">[\s\S]*"Priority": select options: "High", "Low"[\s\S]*<\/data>/);
    expect(p.message).not.toContain('Secret formula'); // only filterable types
  });
});

describe('smart search validation', () => {
  it('converts names to ids, "me" to the caller and keeps relative dates', () => {
    const res = toSmartSearchResult(
      out({
        databaseId: 'db1',
        conditions: [
          { property: 'assignee', operator: 'contains', value: 'me' },
          { property: 'Due', operator: 'on_or_after', value: '2026-12-28' },
          { property: 'Due', operator: 'on_or_before', value: 'one_week_from_now' },
          { property: 'Status', operator: 'status_group_is', value: 'in progress' },
          { property: 'Priority', operator: 'is', value: 'high' },
          { property: 'Points', operator: 'gte', value: '3' },
          { property: 'Done?', operator: 'is_not_checked', value: true },
        ],
        sorts: [{ property: 'Due', direction: 'asc' }],
        summary: 'Your tasks due this week',
      }),
      [tasks, other],
      ctx
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conds = res.result.filter.children.map((c) => (c.kind === 'condition' ? [c.propertyId, c.operator, c.value] : null));
    expect(conds).toEqual([
      ['assignee', 'is_me', undefined],
      ['due', 'on_or_after', '2026-12-28'],
      ['due', 'on_or_before', 'one_week_from_now'],
      ['status', 'status_group_is', ['inProgress']],
      ['priority', 'is', 'p1'],
      ['points', 'gte', 3],
      ['done', 'is_not_checked', undefined],
    ]);
    expect(res.result.sorts).toEqual([{ propertyId: 'due', direction: 'asc' }]);
  });

  it('resolves people by name and the filter runs in the shared engine', () => {
    const res = toSmartSearchResult(out({ databaseId: 'db1', conditions: [{ property: 'Assignee', operator: 'contains', value: ['Ada Obi'] }] }), [tasks], ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const rows = [
      { id: 'r1', title: 'A', properties: { assignee: ['u2'] } },
      { id: 'r2', title: 'B', properties: { assignee: ['me1'] } },
    ] as unknown as RowRecord[];
    const hits = runQuery({ rows, schema: props, filter: res.result.filter, sorts: [], ctx: makeContext({ currentUserId: 'me1' }) });
    expect(hits.map((r) => r.id)).toEqual(['r1']);
  });

  it('rejects unknown databases, properties, options, operators, people and dates', () => {
    expect(toSmartSearchResult(out({ databaseId: 'zzz' }), [tasks], ctx)).toMatchObject({ ok: false });
    expect(toSmartSearchResult(out({ databaseId: null }), [tasks], ctx)).toMatchObject({ ok: false, notFound: true });
    const bad = (c: unknown) => toSmartSearchResult(out({ databaseId: 'db1', conditions: [c] }), [tasks], ctx);
    expect(bad({ property: 'Budget', operator: 'gt', value: 1 })).toMatchObject({ ok: false });
    expect(bad({ property: 'Priority', operator: 'is', value: 'Critical' })).toMatchObject({ ok: false });
    expect(bad({ property: 'Points', operator: 'contains', value: '3' })).toMatchObject({ ok: false });
    expect(bad({ property: 'Points', operator: 'drop_table', value: '3' })).toMatchObject({ ok: false });
    expect(bad({ property: 'Assignee', operator: 'contains', value: 'Nobody' })).toMatchObject({ ok: false });
    expect(bad({ property: 'Due', operator: 'before', value: 'next tuesday' })).toMatchObject({ ok: false });
    expect(bad({ property: 'Secret formula', operator: 'is_empty' })).toMatchObject({ ok: false });
  });
});

describe('usage report', () => {
  it('lists months backwards across years', () => {
    expect(previousMonths('2027-02', 4)).toEqual(['2027-02', '2027-01', '2026-12', '2026-11']);
  });

  it('splits by member and feature, newest history first', () => {
    const r = buildUsageReport(
      '2026-12',
      [
        { uid: null, requests: 5, inputTokens: 1000, outputTokens: 500, costUsd: 0.01234, byFeature: { editor: { requests: 4, inputTokens: 900, outputTokens: 400, costUsd: 0.01 }, smart_search: { requests: 1, inputTokens: 100, outputTokens: 100, costUsd: 0.002 } } },
        { uid: 'a', requests: 1, inputTokens: 100, outputTokens: 100, costUsd: 0.002 },
        { uid: 'b', requests: 4, inputTokens: 900, outputTokens: 400, costUsd: 0.01 },
      ],
      [
        { month: '2026-11', doc: { uid: null, requests: 2, inputTokens: 10, outputTokens: 10, costUsd: 0 } },
        { month: '2026-10', doc: null },
      ]
    );
    expect(r.total).toEqual({ requests: 5, inputTokens: 1000, outputTokens: 500, costUsd: 0.0123 });
    expect(r.byMember.map((m) => m.uid)).toEqual(['b', 'a']);
    expect(r.byFeature.map((f) => f.feature)).toEqual(['editor', 'smart_search']);
    expect(r.history).toEqual([
      { month: '2026-11', requests: 2, inputTokens: 10, outputTokens: 10, costUsd: 0 },
      { month: '2026-10', requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
    ]);
  });
});
