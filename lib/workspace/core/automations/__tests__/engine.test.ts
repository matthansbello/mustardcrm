import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_AUTOMATION_DEPTH, type Automation, type AutomationAction, type Page } from '../../../shared/types';
import {
  computeNextRunAt,
  depthOfWrite,
  dispatchEvent,
  eventsForPageWrite,
  runAutomation,
  runButtonBlock,
  runButtonProperty,
  runDueAutomation,
  type EngineDeps,
  type TriggerEvent,
} from '../engine';
import { FakeStore, NOW, WS, fakePorts, makeAutomation, member, type FakePorts } from './fakes';

let store: FakeStore;
let ports: FakePorts;
let deps: EngineDeps;

beforeEach(() => {
  store = new FakeStore();
  ports = fakePorts();
  deps = { store, ports, appUrl: 'https://app.test', now: () => NOW };
});

const event = (type: TriggerEvent['type'], page: Page | null, extra: Partial<TriggerEvent> = {}): TriggerEvent => ({
  type,
  workspaceId: WS,
  databaseId: 'db1',
  page,
  actorId: 'bob',
  depth: 0,
  ...extra,
});

const setNotes = (text: string): AutomationAction => ({ type: 'set_properties', values: { notes: { kind: 'literal', value: text } } });

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

describe('triggers', () => {
  it('page_added: runs on a new row', async () => {
    const row = store.addRow('r1');
    const a = makeAutomation('a1', { type: 'page_added' }, [setNotes('Welcome {{title}}')]);
    const [ev] = eventsForPageWrite(null, row);
    expect(ev.type).toBe('page_added');
    const runs = await dispatchEvent(deps, [a], ev);
    expect(runs.map((r) => r.status)).toEqual(['success']);
    expect(store.pages.get('r1')!.properties.notes).toBe('Welcome r1');
    expect(store.results).toEqual([{ automationId: 'a1', at: NOW.toISOString(), error: null }]);
  });

  it('dispatch dedupes repeated deliveries of the same event', async () => {
    const row = store.addRow('r1');
    const a = makeAutomation('a1', { type: 'page_added' }, [setNotes('once')]);
    const [ev] = eventsForPageWrite(null, row);
    await dispatchEvent(deps, [a], ev, { dedupeKey: 'ev_123_page_added' });
    await dispatchEvent(deps, [a], ev, { dedupeKey: 'ev_123_page_added' });
    expect(store.runs.map((r) => r.id)).toEqual(['ev_123_page_added_a1']);
    expect(store.writes).toHaveLength(1);
  });

  it('disabled automations and other databases never run', async () => {
    const row = store.addRow('r1');
    const off = makeAutomation('a1', { type: 'page_added' }, [setNotes('x')], { enabled: false });
    const other = makeAutomation('a2', { type: 'page_added' }, [setNotes('x')], { databaseId: 'db2' });
    expect(await dispatchEvent(deps, [off, other], eventsForPageWrite(null, row)[0])).toEqual([]);
  });

  it('page_added: ignores templates, trashed pages and non-rows', () => {
    expect(eventsForPageWrite(null, store.addRow('t', { isTemplate: true }))).toEqual([]);
    expect(eventsForPageWrite(null, store.addRow('d', { deletedAt: NOW.toISOString() }))).toEqual([]);
    expect(eventsForPageWrite(null, store.pages.get('c1')!)).toEqual([]);
  });

  it('property_edited: fires only when the watched property changes, honouring the value condition', async () => {
    const before = store.addRow('r1', { properties: { status: 'todo' } });
    const after: Page = { ...before, properties: { status: 'done' }, updatedBy: 'bob' };
    store.pages.set('r1', after);
    const whenDone = makeAutomation('a1', { type: 'property_edited', propertyId: 'status', condition: { kind: 'condition', id: 'c', propertyId: 'status', operator: 'is', value: 'done' } }, [setNotes('done!')]);
    const whenTodo = makeAutomation('a2', { type: 'property_edited', propertyId: 'status', condition: { kind: 'condition', id: 'c', propertyId: 'status', operator: 'is', value: 'todo' } }, [setNotes('todo!')]);
    const onNotes = makeAutomation('a3', { type: 'property_edited', propertyId: 'notes' }, [setNotes('x')]);
    const [ev] = eventsForPageWrite(before, after);
    expect(ev.type).toBe('property_edited');
    const runs = await dispatchEvent(deps, [whenDone, whenTodo, onNotes], ev);
    expect(runs.map((r) => r.automationId)).toEqual(['a1']);
    expect(store.pages.get('r1')!.properties.notes).toBe('done!');
  });

  it('property_edited: no event when nothing changed', () => {
    const row = store.addRow('r1', { properties: { status: 'todo' } });
    expect(eventsForPageWrite(row, { ...row, updatedAt: 'later' })).toEqual([]);
  });

  it('date_arrives: runs once per matching row per day (offset and idempotency)', async () => {
    store.addRow('due-today', { properties: { due: { start: '2026-03-10' } } });
    store.addRow('due-tomorrow', { properties: { due: { start: '2026-03-11' } } });
    store.addRow('no-date');
    const a = makeAutomation('a1', { type: 'date_arrives', propertyId: 'due', time: '09:00' }, [setNotes('due today')]);
    const runs = await runDueAutomation(deps, a);
    expect(runs.map((r) => [r.pageId, r.status])).toEqual([['due-today', 'success']]);
    expect(runs[0].id).toBe('da_a1_due-today_2026-03-10');
    // Second pass the same day does nothing.
    expect(await runDueAutomation(deps, a)).toEqual([]);
    // One day before the date.
    const before = makeAutomation('a2', { type: 'date_arrives', propertyId: 'due', offsetDays: -1 }, [setNotes('due tomorrow')]);
    expect((await runDueAutomation(deps, before)).map((r) => r.pageId)).toEqual(['due-tomorrow']);
  });

  it('date_arrives: next check is the configured time in the workspace timezone', () => {
    const a = makeAutomation('a1', { type: 'date_arrives', propertyId: 'due', time: '09:00' }, []);
    // 11:00 Lagos now → tomorrow 09:00 Lagos = 08:00Z.
    expect(computeNextRunAt(a, 'Africa/Lagos', NOW)).toBe('2026-03-11T08:00:00.000Z');
    expect(computeNextRunAt({ ...a, enabled: false }, 'Africa/Lagos', NOW)).toBeNull();
  });

  it('scheduled: runs without a row and computes the next cron run in its timezone', async () => {
    const a = makeAutomation('a1', { type: 'scheduled', cron: '30 8 * * 1-5', timezone: 'Africa/Lagos' }, [
      { type: 'add_page', databaseId: 'db1', title: 'Stand-up {{today}}' },
    ]);
    const runs = await runDueAutomation(deps, a);
    expect(runs.map((r) => [r.status, r.pageId, r.triggerType])).toEqual([['success', null, 'scheduled']]);
    expect(store.created[0].page.title).toBe('Stand-up 2026-03-10');
    // Tue 2026-03-10 11:00 Lagos → Wed 08:30 Lagos = 07:30Z.
    expect(computeNextRunAt(a, 'UTC', NOW)).toBe('2026-03-11T07:30:00.000Z');
  });

  it('scheduled: page actions fail clearly', async () => {
    const a = makeAutomation('a1', { type: 'scheduled', cron: '0 9 * * *', timezone: 'Africa/Lagos' }, [{ type: 'archive_page' }]);
    const [run] = await runDueAutomation(deps, a);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/needs a row/);
  });

  it('form_submitted: fires for rows created through a form (optionally a specific form view)', async () => {
    const row = store.addRow('r1', { source: { kind: 'form', id: 'view1' } });
    const events = eventsForPageWrite(null, row);
    expect(events.map((e) => e.type)).toEqual(['page_added', 'form_submitted']);
    const formEvent = events[1];
    const any = makeAutomation('a1', { type: 'form_submitted' }, [setNotes('any form')]);
    const other = makeAutomation('a2', { type: 'form_submitted', viewId: 'view2' }, [setNotes('other form')]);
    const runs = await dispatchEvent(deps, [any, other], formEvent);
    expect(runs.map((r) => r.automationId)).toEqual(['a1']);
  });

  it('button_clicked: a button property runs its own actions, then matching button_clicked automations', async () => {
    const db = store.databases.get('db1')!;
    db.properties.btn = { id: 'btn', name: 'Complete', type: 'button', actions: [{ type: 'set_properties', values: { status: { kind: 'literal', value: 'done' } } }] };
    const row = store.addRow('r1', { properties: { status: 'todo' } });
    const auto = makeAutomation('a1', { type: 'button_clicked', propertyId: 'btn' }, [{ type: 'set_properties', values: { owner: { kind: 'trigger_user' } } }]);
    const otherButton = makeAutomation('a2', { type: 'button_clicked', propertyId: 'other' }, [setNotes('nope')]);
    const res = await runButtonProperty(deps, { database: db, page: row, propertyId: 'btn', clicker: member('bob'), automations: [auto, otherButton] });
    expect(res).toMatchObject({ ok: true, error: null });
    expect(res.runs.map((r) => r.automationId)).toEqual(['a1']);
    const after = store.pages.get('r1')!;
    expect(after.properties.status).toBe('done');
    expect(after.properties.owner).toEqual(['bob']);
    // The button's own write is the clicker's; the automation's write carries its id and depth.
    expect(store.writes[0].meta).toMatchObject({ actor: 'bob', depth: 0 });
    expect(store.writes[1].meta).toMatchObject({ actor: 'automation:a1', depth: 1 });
  });

  it('button_clicked: the clicker needs edit access to the row', async () => {
    const db = store.databases.get('db1')!;
    const row = store.addRow('r1', {}, { owners: ['alice'], editors: [], commenters: [], viewers: ['ws:ws1:member'] });
    const res = await runButtonProperty(deps, { database: db, page: row, propertyId: 'btn', clicker: member('bob'), automations: [] });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/edit access/);
  });

  it('webhook: the JSON body fills add_page values and {{body.*}} templates', async () => {
    const a = makeAutomation('a1', { type: 'webhook' }, [
      { type: 'add_page', databaseId: 'db1', values: { notes: { kind: 'literal', value: 'From {{body.source}}' } } },
    ]);
    const runs = await dispatchEvent(deps, [a], event('webhook', null, { actorId: null, payload: { Name: 'Lead: Ada', Status: 'Done', count: '42', source: 'Typeform', unknown: 'x' } }));
    expect(runs[0].status).toBe('success');
    const created = store.created[0].page;
    expect(created.title).toBe('Lead: Ada');
    expect(created.properties).toMatchObject({ status: 'done', count: 42, notes: 'From Typeform' });
    expect(created.source).toEqual({ kind: 'automation', id: 'a1' });
    expect(runs[0].payload).toMatchObject({ source: 'Typeform' });
  });
});

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function runOn(actions: AutomationAction[], page: Page | null, extra: Partial<Automation> = {}, ev: Partial<TriggerEvent> = {}) {
  const a = makeAutomation('a1', { type: page ? 'page_added' : 'webhook' }, actions, extra);
  const run = await runAutomation(deps, a, event(page ? 'page_added' : 'webhook', page, ev));
  return run!;
}

describe('actions', () => {
  it('set_properties: every value kind', async () => {
    const row = store.addRow('r1', { properties: { owner: ['carol'], rel: ['p1'] } });
    const run = await runOn(
      [
        {
          type: 'set_properties',
          values: {
            title: { kind: 'literal', value: 'Renamed for {{Owner}}' },
            status: { kind: 'literal', value: 'Done' },
            owner: { kind: 'trigger_user' },
            due: { kind: 'today', offsetDays: 2 },
            notes: { kind: 'now' },
            done: { kind: 'clear' },
            rel: { kind: 'relation_add', pageIds: ['p2', 'p1'] },
          },
        },
        { type: 'set_properties', values: { count: { kind: 'literal', value: 7 } } },
      ],
      row
    );
    expect(run.status).toBe('success');
    const after = store.pages.get('r1')!;
    expect(after.title).toBe('Renamed for CAROL');
    expect(after.properties).toMatchObject({
      status: 'done',
      owner: ['carol', 'bob'],
      due: { start: '2026-03-12', end: null },
      notes: NOW.toISOString(),
      done: false,
      rel: ['p1', 'p2'],
      count: 7,
    });
    expect(store.writes.every((w) => w.meta.actor === 'automation:a1' && w.meta.depth === 1)).toBe(true);
  });

  it('set_properties: an invalid value fails the run with a readable step error', async () => {
    const row = store.addRow('r1');
    const run = await runOn([setNotes('ok'), { type: 'set_properties', values: { status: { kind: 'literal', value: 'Nope' } } }], row);
    expect(run.status).toBe('failed');
    expect(run.error).toBe('Step 2 (Edit property): “Status” can’t be set to that value.');
    expect(store.results[0].error).toBe(run.error);
  });

  it('add_page: creates a row in another database from a template, relating back to the trigger page', async () => {
    store.addRow('tpl', { databaseId: 'db2', isTemplate: true, title: 'Template title', properties: { notes: 'from template' } });
    const row = store.addRow('r1');
    const run = await runOn([{ type: 'add_page', databaseId: 'db2', templateId: 'tpl', values: { rel: { kind: 'trigger_page' } } }], row);
    expect(run.status).toBe('success');
    const { page, input, meta } = store.created[0];
    expect(page.databaseId).toBe('db2');
    expect(input.templateId).toBe('tpl');
    expect(page.title).toBe('Template title');
    expect(page.properties).toMatchObject({ notes: 'from template', rel: ['r1'] });
    expect(meta).toMatchObject({ actor: 'automation:a1', depth: 1 });
  });

  it('add_page / edit_pages: refuse databases the automation’s creator can’t edit', async () => {
    store.pages.set('c2', { ...store.pages.get('c2')!, acl: { owners: ['carol'], editors: [], commenters: [], viewers: ['ws:ws1:member'] } });
    const row = store.addRow('r1');
    const run = await runOn([{ type: 'add_page', databaseId: 'db2' }], row);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/can’t edit “Projects”/);
    const run2 = await runOn([{ type: 'edit_pages', databaseId: 'db2', filter: null, values: {} }], row);
    expect(run2.status).toBe('failed');
    expect(store.created).toHaveLength(0);
  });

  it('access is checked for the creator *and* the last editor at run time', async () => {
    const row = store.addRow('r1');
    store.members.set('bob', member('bob', { status: 'suspended' }));
    const run = await runOn([setNotes('x')], row, { updatedBy: 'bob' });
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/no longer an active member/);
  });

  it('edit_pages: edits rows matching the filter', async () => {
    store.addRow('p1', { databaseId: 'db2', properties: { status: 'todo' } });
    store.addRow('p2', { databaseId: 'db2', properties: { status: 'done' } });
    store.addRow('p3', { databaseId: 'db2', properties: { status: 'todo' } });
    const row = store.addRow('r1');
    const run = await runOn(
      [
        {
          type: 'edit_pages',
          databaseId: 'db2',
          filter: { kind: 'group', id: 'g', conjunction: 'and', children: [{ kind: 'condition', id: 'c', propertyId: 'status', operator: 'is', value: 'todo' }] },
          values: { notes: { kind: 'literal', value: 'touched by {{title}}' } },
        },
      ],
      row
    );
    expect(run.status).toBe('success');
    expect(store.writes.map((w) => w.pageId).sort()).toEqual(['p1', 'p3']);
    expect(store.pages.get('p1')!.properties.notes).toBe('touched by r1');
    expect(store.pages.get('p2')!.properties.notes).toBeUndefined();
  });

  it('notify: users plus people in person properties', async () => {
    const row = store.addRow('r1', { properties: { owner: ['carol'] } });
    const run = await runOn([{ type: 'notify', userIds: ['alice'], includePersonPropertyIds: ['owner'], message: '{{title}} needs you' }], row);
    expect(run.status).toBe('success');
    expect(store.notifications[0]).toMatchObject({ type: 'automation', recipientIds: ['alice', 'carol'], actorId: 'automation:a1', payload: { text: 'r1 needs you' } });
    expect(store.notifications[0].page?.id).toBe('r1');
  });

  it('send_email: literal addresses plus person properties, templated, through the email port', async () => {
    const row = store.addRow('r1', { properties: { owner: ['carol'] } });
    const run = await runOn([{ type: 'send_email', to: ['Client@Example.org', 'not-an-email'], includePersonPropertyIds: ['owner'], subject: 'About {{title}}', body: 'Status: {{Status}}' }], row);
    expect(run.status).toBe('success');
    const call = ports.calls.find((c) => c.port === 'email')!.input as { to: string[]; subject: string; text: string };
    expect(call.to).toEqual(['client@example.org', 'carol@example.com']);
    expect(call.subject).toBe('About r1');
    expect(call.text).toContain('https://app.test/w/ws1/p/r1');
  });

  it('google_chat: sends the templated message through the chat port', async () => {
    const row = store.addRow('r1');
    const run = await runOn([{ type: 'google_chat', webhookId: 'hook1', message: 'New task: {{title}} {{url}}' }], row);
    expect(run.status).toBe('success');
    expect(ports.calls).toEqual([{ port: 'chat', input: { workspaceId: WS, webhookId: 'hook1', text: 'New task: r1 https://app.test/w/ws1/p/r1' } }]);
  });

  it('google_calendar_event: upserts an event from the date and attendee properties as the owner', async () => {
    const row = store.addRow('r1', { properties: { due: { start: '2026-03-20', end: null }, owner: ['bob'] } });
    const run = await runOn([{ type: 'google_calendar_event', calendarId: 'primary', datePropertyId: 'due', titleTemplate: 'Due: {{title}}', addMeet: true, attendeePropertyIds: ['owner'] }], row);
    expect(run.status).toBe('success');
    expect(ports.calls[0]).toMatchObject({
      port: 'calendar',
      input: { ownerUid: 'alice', calendarId: 'primary', title: 'Due: r1', start: '2026-03-20', allDay: true, attendeeEmails: ['bob@example.com'], addMeet: true },
    });
  });

  it('google_calendar_event: an empty date fails clearly', async () => {
    const run = await runOn([{ type: 'google_calendar_event', calendarId: 'primary', datePropertyId: 'due' }], store.addRow('r1'));
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/“Due” is empty/);
  });

  it('webhook: posts the page (and its properties when asked); HTTP errors fail the run', async () => {
    const row = store.addRow('r1', { properties: { status: 'done' } });
    const run = await runOn([{ type: 'webhook', url: 'https://hooks.example.com/x', includeProperties: true }], row);
    expect(run.status).toBe('success');
    const { url, body } = ports.calls[0].input as { url: string; body: { page: { properties: Record<string, string> } } };
    expect(url).toBe('https://hooks.example.com/x');
    expect(body.page.properties.Status).toBe('Done');

    ports = fakePorts({ webhookStatus: 500 });
    deps = { ...deps, ports };
    const failed = await runOn([{ type: 'webhook', url: 'https://hooks.example.com/x', includeProperties: false }], row);
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/HTTP 500/);
  });

  it('ai_autofill: goes to the AI port (Phase 4 placeholder fails readably)', async () => {
    const run = await runOn([{ type: 'ai_autofill', propertyIds: ['notes'] }], store.addRow('r1'));
    expect(run.status).toBe('failed');
    expect(run.error).toBe('AI autofill: AI autofill arrives in Phase 4');
  });

  it('duplicate_page: copies the row', async () => {
    const run = await runOn([{ type: 'duplicate_page' }], store.addRow('r1'));
    expect(run.status).toBe('success');
    expect(store.duplicated[0]).toMatchObject({ source: 'r1', meta: { actor: 'automation:a1', depth: 1 } });
  });

  it('archive_page: archives the row', async () => {
    const run = await runOn([{ type: 'archive_page' }], store.addRow('r1'));
    expect(run.status).toBe('success');
    expect(store.pages.get('r1')!.archivedAt).toBe(NOW.toISOString());
  });

  it('conditions: rows that don’t match are left alone (logged as skipped for explicit triggers)', async () => {
    const row = store.addRow('r1', { properties: { status: 'todo' } });
    const conditions = { kind: 'group' as const, id: 'g', conjunction: 'and' as const, children: [{ kind: 'condition' as const, id: 'c', propertyId: 'status', operator: 'is' as const, value: 'done' }] };
    const a = makeAutomation('a1', { type: 'page_added' }, [setNotes('x')], { conditions });
    expect(await runAutomation(deps, a, event('page_added', row))).toBeNull();
    const skipped = await runAutomation(deps, a, event('page_added', row), { logConditionSkips: true });
    expect(skipped?.status).toBe('skipped');
    expect(store.writes).toHaveLength(0);
    expect(store.results).toHaveLength(0);
  });

  it('button blocks: only block actions, run as the clicker', async () => {
    const host = store.pages.get('c1')!;
    const ok = await runButtonBlock(deps, { hostPage: host, clicker: member('bob'), actions: [{ type: 'add_page', databaseId: 'db1', title: 'From a button' }, { type: 'google_chat', webhookId: 'h', message: 'hi' }] });
    expect(ok).toEqual({ ok: true, error: null });
    expect(store.created[0].meta).toMatchObject({ actor: 'bob', depth: 0 });
    const bad = await runButtonBlock(deps, { hostPage: host, clicker: member('bob'), actions: [{ type: 'archive_page' }] });
    expect(bad.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Loop guard (§8.2 acceptance: "a loop guard is proven by test")
// ---------------------------------------------------------------------------

describe('loop guard', () => {
  it('two automations that trigger each other stop at depth 5', async () => {
    const row = store.addRow('r1', { properties: { count: 0 } });
    // A: when Count changes, write Notes. B: when Notes changes, bump Count → A again …
    const a = makeAutomation('A', { type: 'property_edited', propertyId: 'count' }, [setNotes('ping {{Count}}')]);
    const b = makeAutomation('B', { type: 'property_edited', propertyId: 'notes' }, [{ type: 'set_properties', values: { count: { kind: 'literal', value: 0 } } }]);
    let counter = 0;
    // Simulate the Firestore trigger: every write produces events that are dispatched.
    store.onWrite = async (before, after) => {
      for (const ev of eventsForPageWrite(before, after)) await dispatchEvent(deps, [a, b], ev);
    };
    // Make every B write actually change Count.
    const realUpdate = store.updatePage.bind(store);
    store.updatePage = async (page, patch, meta) => {
      if (patch.properties && 'count' in patch.properties) patch = { ...patch, properties: { ...patch.properties, count: ++counter } };
      return realUpdate(page, patch, meta);
    };

    // A person edits Count (depth 0).
    const before = store.pages.get('r1')!;
    const after: Page = { ...before, properties: { ...before.properties, count: 100 }, updatedBy: 'bob' };
    store.pages.set('r1', after);
    for (const ev of eventsForPageWrite(before, after)) await dispatchEvent(deps, [a, b], ev);

    const ran = store.runs.filter((r) => r.status === 'success').sort((x, y) => x.depth - y.depth);
    const skipped = store.runs.filter((r) => r.status === 'skipped');
    expect(ran.map((r) => [r.automationId, r.depth])).toEqual([
      ['A', 0],
      ['B', 1],
      ['A', 2],
      ['B', 3],
      ['A', 4],
    ]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ automationId: 'B', depth: MAX_AUTOMATION_DEPTH });
    expect(skipped[0].error).toMatch(/loop guard/);
    // Every automation write is stamped with its id and the next depth.
    expect(store.writes.map((w) => w.meta.depth)).toEqual([1, 2, 3, 4, 5]);
    expect(depthOfWrite(store.pages.get('r1')!)).toBe(5);
    // Skipped runs don't count as runs or errors on the automation.
    expect(store.results).toHaveLength(5);
  });

  it('a person’s edit always counts as depth 0', () => {
    expect(depthOfWrite({ updatedBy: 'bob', automationDepth: 4 })).toBe(0);
    expect(depthOfWrite({ updatedBy: 'automation:x', automationDepth: 3 })).toBe(3);
  });
});
