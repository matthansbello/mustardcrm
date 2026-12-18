import { describe, expect, it } from 'vitest';
import { diffProperties, displayValue } from '../propertyDiff';
import type { Database, PropertyDef } from '../types';

const props: Record<string, PropertyDef> = {
  title: { id: 'title', name: 'Name', type: 'title' },
  status: {
    id: 'status',
    name: 'Status',
    type: 'status',
    groups: { todo: [{ id: 'todo', name: 'Not started', color: 'gray' }], inProgress: [{ id: 'doing', name: 'In progress', color: 'blue' }], complete: [{ id: 'done', name: 'Done', color: 'green' }] },
  } as PropertyDef,
  owner: { id: 'owner', name: 'Owner', type: 'person', allowMultiple: true } as PropertyDef,
  due: { id: 'due', name: 'Due', type: 'date' } as PropertyDef,
  ok: { id: 'ok', name: 'Approved', type: 'checkbox' } as PropertyDef,
  tags: { id: 'tags', name: 'Tags', type: 'multi_select', options: [{ id: 'a', name: 'Alpha', color: 'red' }] } as PropertyDef,
};
const db: Pick<Database, 'properties' | 'propertyOrder'> = { properties: props, propertyOrder: Object.keys(props) };
const names: Record<string, string> = { u1: 'Ada', u2: 'Bola' };
const nameOf = (u: string) => names[u] || 'Unknown';

describe('diffProperties', () => {
  it('ignores unchanged values and the title', () => {
    expect(diffProperties(db, { title: 'a', status: 'todo' }, { title: 'b', status: 'todo' })).toEqual([]);
  });

  it('describes a status change with option names', () => {
    const [c] = diffProperties(db, { status: 'todo' }, { status: 'done' });
    expect(c).toMatchObject({ propertyId: 'status', name: 'Status', from: 'Not started', to: 'Done', addedPeople: [] });
  });

  it('reports only newly added people', () => {
    const [c] = diffProperties(db, { owner: ['u1'] }, { owner: ['u1', 'u2'] }, nameOf);
    expect(c.addedPeople).toEqual(['u2']);
    expect(c.to).toBe('Ada, Bola');
  });

  it('treats a cleared value as empty', () => {
    const [c] = diffProperties(db, { due: { start: '2026-01-02' } }, { due: null });
    expect(c).toMatchObject({ from: '2026-01-02', to: '' });
  });

  it('skips properties the database no longer has', () => {
    expect(diffProperties(db, { gone: 'x' }, { gone: 'y' })).toEqual([]);
  });

  it('handles a missing before map (new row)', () => {
    const changes = diffProperties(db, undefined, { ok: true, tags: ['a'] });
    expect(changes.map((c) => c.to)).toEqual(['Checked', 'Alpha']);
  });
});

describe('displayValue', () => {
  it('formats date ranges and deleted options', () => {
    expect(displayValue(props.due, { start: '2026-01-01', end: '2026-01-05' })).toBe('2026-01-01 → 2026-01-05');
    expect(displayValue(props.tags, ['zzz'])).toBe('Deleted option');
  });
});
