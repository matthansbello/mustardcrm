import { describe, expect, it } from 'vitest';
import { nextReverseValue, planRelationSync, verifiedReverse } from '../relationSync';
import type { PropertyDef } from '../types';

const tasks = {
  id: 'db_tasks',
  properties: {
    t: { id: 't', name: 'Name', type: 'title' },
    proj: { id: 'proj', name: 'Project', type: 'relation', targetDatabaseId: 'db_proj', twoWay: true, reversePropertyId: 'tasks', limit: 1 },
    oneway: { id: 'oneway', name: 'Docs', type: 'relation', targetDatabaseId: 'db_docs', twoWay: false },
  } as Record<string, PropertyDef>,
};
const projects = {
  id: 'db_proj',
  properties: {
    tasks: { id: 'tasks', name: 'Tasks', type: 'relation', targetDatabaseId: 'db_tasks', twoWay: true, reversePropertyId: 'proj' },
  } as Record<string, PropertyDef>,
};

describe('planRelationSync', () => {
  it('adds and removes on two-way relations only', () => {
    const ops = planRelationSync(tasks, { id: 'r1', properties: { proj: ['p1'], oneway: ['d1'] } }, { id: 'r1', properties: { proj: ['p2'], oneway: [] } });
    expect(ops).toEqual([{ targetDatabaseId: 'db_proj', reversePropertyId: 'tasks', add: ['p2'], remove: ['p1'] }]);
  });

  it('treats a deleted row as emptied, and ignores self-references', () => {
    expect(planRelationSync(tasks, { id: 'r1', properties: { proj: ['p1', 'r1'] } }, null)).toEqual([
      { targetDatabaseId: 'db_proj', reversePropertyId: 'tasks', add: [], remove: ['p1'] },
    ]);
  });

  it('does nothing when relations are unchanged', () => {
    expect(planRelationSync(tasks, { id: 'r1', properties: { proj: ['p1'] } }, { id: 'r1', properties: { proj: ['p1'] } })).toEqual([]);
  });
});

describe('verifiedReverse', () => {
  const rel = tasks.properties.proj as PropertyDef & { type: 'relation' };
  it('accepts a mutual pairing', () => {
    expect(verifiedReverse(rel, 'db_tasks', projects)?.id).toBe('tasks');
  });
  it('rejects a one-sided or forged pairing', () => {
    const forged = { id: 'db_proj', properties: { tasks: { ...projects.properties.tasks, reversePropertyId: 'other' } as PropertyDef } };
    expect(verifiedReverse(rel, 'db_tasks', forged)).toBeNull();
    expect(verifiedReverse(rel, 'db_other', projects)).toBeNull();
    expect(verifiedReverse(rel, 'db_tasks', null)).toBeNull();
  });
});

describe('nextReverseValue', () => {
  it('is idempotent', () => {
    expect(nextReverseValue(['r1'], 'r1', 'add', undefined)).toBeNull();
    expect(nextReverseValue([], 'r1', 'remove', undefined)).toBeNull();
  });
  it('appends, removes, and replaces when limited to one', () => {
    expect(nextReverseValue(['a'], 'r1', 'add', undefined)).toEqual(['a', 'r1']);
    expect(nextReverseValue(['a'], 'r1', 'add', 1)).toEqual(['r1']);
    expect(nextReverseValue(['a', 'r1'], 'r1', 'remove', 1)).toEqual(['a']);
  });
});
