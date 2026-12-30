'use client';

import React, { useState } from 'react';
import { ChevronDown, FileText, Pencil, Plus, Repeat, Star } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { MenuItem, MenuLabel, MenuSeparator, Popover } from '@/components/workspace/ui/Popover';
import { wsApi } from '@/lib/workspace/client/api';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { DEFAULT_TIMEZONE } from '@/lib/workspace/shared/config';
import { formatDateForDisplay } from '@/lib/workspace/shared/query';
import type { Database, Page, Recurrence } from '@/lib/workspace/shared/types';
import { describeRecurrence, nextRecurrence } from '@/lib/workspace/shared/workItems';

interface Props {
  database: Database;
  templates: Page[];
  editable: boolean;
  /** Plain "New" (uses the default template when there is one). */
  onNewRow: () => void;
  /** A row with no template, even when there is a default. */
  onBlankRow: () => void;
  /** Open a row or template in the side panel. */
  onOpenRow: (id: string) => void;
}

/**
 * The "New ▾" split button: a blank row, a row from one of the database's templates, and
 * managing templates (edit, set default, repeat on a schedule).
 */
export function RowTemplatesMenu({ database, templates, editable, onNewRow, onBlankRow, onOpenRow }: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [repeatFor, setRepeatFor] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  if (!editable) return null;

  const fromTemplate = async (t: Page) => {
    setAnchor(null);
    setBusy(true);
    try {
      const res = await wsApi.templateAction(database.id, { action: 'instantiate', templateId: t.id });
      if (res.page) onOpenRow(res.page.id);
    } catch (err) {
      toast.error(err, 'Could not create the page.');
    } finally {
      setBusy(false);
    }
  };

  const newTemplate = async () => {
    setAnchor(null);
    try {
      const res = await wsApi.createPage({ parent: { type: 'database', id: database.id }, isTemplate: true, title: 'New template' });
      if (res.page) onOpenRow(res.page.id);
    } catch (err) {
      toast.error(err, 'Could not create the template.');
    }
  };

  const setDefault = async (templateId: string | null) => {
    try {
      await wsApi.templateAction(database.id, { action: 'set_default', templateId });
    } catch (err) {
      toast.error(err, 'Could not change the default template.');
    }
  };

  return (
    <>
      <div className="inline-flex">
        <button type="button" onClick={onNewRow} disabled={busy} className="btn btn-primary btn-sm rounded-r-none">
          <Plus className="h-3.5 w-3.5" /> New
        </button>
        <button
          type="button"
          aria-label="New from a template"
          aria-haspopup="menu"
          onClick={(e) => setAnchor(e.currentTarget)}
          className="btn btn-primary btn-sm rounded-l-none border-l border-white/20 px-1.5"
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} width={280} align="end">
        {database.defaultTemplateId && templates.some((t) => t.id === database.defaultTemplateId) && (
          <MenuItem icon={FileText} onClick={() => { setAnchor(null); onBlankRow(); }}>
            Empty page
          </MenuItem>
        )}
        <MenuLabel>Templates for {database.title || 'this database'}</MenuLabel>
        {templates.length === 0 && <p className="px-2 pb-1 text-[12px] text-fg-subtle">Templates pre-fill properties and page content for new rows.</p>}
        {templates.map((t) => (
          <div key={t.id} className="group flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <MenuItem icon={FileText} onClick={() => void fromTemplate(t)}>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{t.title || 'Untitled template'}</span>
                  {database.defaultTemplateId === t.id && <span className="badge-blue shrink-0 text-[10px]">Default</span>}
                  {t.recurrence?.enabled && <Repeat className="h-3 w-3 shrink-0 text-fg-subtle" aria-label="Repeats" />}
                </span>
              </MenuItem>
            </div>
            <TemplateActions
              template={t}
              isDefault={database.defaultTemplateId === t.id}
              onEdit={() => {
                setAnchor(null);
                onOpenRow(t.id);
              }}
              onDefault={() => void setDefault(database.defaultTemplateId === t.id ? null : t.id)}
              onRepeat={() => {
                setAnchor(null);
                setRepeatFor(t);
              }}
            />
          </div>
        ))}
        <MenuSeparator />
        <MenuItem icon={Plus} onClick={() => void newTemplate()}>
          New template
        </MenuItem>
      </Popover>
      {repeatFor && <RecurrenceDialog database={database} template={repeatFor} onClose={() => setRepeatFor(null)} />}
    </>
  );
}

function TemplateActions({ template, isDefault, onEdit, onDefault, onRepeat }: { template: Page; isDefault: boolean; onEdit: () => void; onDefault: () => void; onRepeat: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        type="button"
        aria-label={`Options for ${template.title || 'template'}`}
        onClick={(e) => setAnchor(e.currentTarget)}
        className="mr-1 rounded px-1.5 py-1 text-[12px] text-fg-subtle opacity-0 hover:bg-surface-3 hover:text-fg focus:opacity-100 group-hover:opacity-100"
      >
        •••
      </button>
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} side="right" width={200}>
        <MenuItem icon={Pencil} onClick={() => { setAnchor(null); onEdit(); }}>
          Edit template
        </MenuItem>
        <MenuItem icon={Star} onClick={() => { setAnchor(null); onDefault(); }}>
          {isDefault ? 'Remove as default' : 'Set as default'}
        </MenuItem>
        <MenuItem icon={Repeat} onClick={() => { setAnchor(null); onRepeat(); }}>
          {template.recurrence?.enabled ? 'Change repeat…' : 'Repeat…'}
        </MenuItem>
      </Popover>
    </>
  );
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Edit a template's recurrence: daily / weekly on days / monthly on a day, at a time. */
function RecurrenceDialog({ database, template, onClose }: { database: Database; template: Page; onClose: () => void }) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const tz = template.recurrence?.timezone || workspace?.settings?.timezone || DEFAULT_TIMEZONE;
  const initial = template.recurrence;
  const [frequency, setFrequency] = useState<Recurrence['frequency']>(initial?.frequency ?? 'weekly');
  const [interval, setInterval] = useState(initial?.interval ?? 1);
  const [weekdays, setWeekdays] = useState<number[]>(initial?.weekdays ?? [1]);
  const [dayOfMonth, setDayOfMonth] = useState(initial?.dayOfMonth ?? 1);
  const [time, setTime] = useState(initial?.time ?? '09:00');
  const [saving, setSaving] = useState(false);

  const rule: Recurrence = {
    frequency,
    interval,
    ...(frequency === 'weekly' ? { weekdays } : {}),
    ...(frequency === 'monthly' ? { dayOfMonth } : {}),
    time,
    timezone: tz,
    enabled: true,
  };
  const valid = interval >= 1 && interval <= 365 && (frequency !== 'weekly' || weekdays.length > 0);
  const next = valid ? nextRecurrence(rule, Date.now()) : null;

  const save = async (recurrence: Recurrence | null) => {
    setSaving(true);
    try {
      await wsApi.templateAction(database.id, {
        action: 'set_recurrence',
        templateId: template.id,
        recurrence: recurrence && {
          frequency: recurrence.frequency,
          interval: recurrence.interval,
          weekdays: recurrence.weekdays,
          dayOfMonth: recurrence.dayOfMonth,
          time: recurrence.time,
          timezone: recurrence.timezone,
          enabled: true,
        },
      });
      toast.success(recurrence ? `“${template.title || 'Template'}” now repeats: ${describeRecurrence(recurrence)}.` : 'Repeat turned off.');
      onClose();
    } catch (err) {
      toast.error(err, 'Could not save the repeat.');
    } finally {
      setSaving(false);
    }
  };

  const unit = frequency === 'daily' ? 'day' : frequency === 'weekly' ? 'week' : 'month';
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Repeat “${template.title || 'Untitled template'}”`}
      description={`A new page is created from this template on schedule (times in ${tz}).`}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          {initial?.enabled ? (
            <button type="button" className="btn btn-ghost btn-sm text-rose-300" disabled={saving} onClick={() => void save(null)}>
              Stop repeating
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={!valid || saving} onClick={() => void save(rule)}>
              Save
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-fg-muted">Every</span>
          <input
            type="number"
            min={1}
            max={365}
            value={interval}
            onChange={(e) => setInterval(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
            className="input h-8 w-16"
            aria-label="Interval"
          />
          <select value={frequency} onChange={(e) => setFrequency(e.target.value as Recurrence['frequency'])} className="input h-8 w-auto" aria-label="Frequency">
            <option value="daily">{interval === 1 ? 'day' : 'days'}</option>
            <option value="weekly">{interval === 1 ? 'week' : 'weeks'}</option>
            <option value="monthly">{interval === 1 ? 'month' : 'months'}</option>
          </select>
          <span className="text-fg-muted">at</span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value || '09:00')} className="input h-8 w-28" aria-label="Time" />
        </div>
        {frequency === 'weekly' && (
          <fieldset>
            <legend className="mb-1.5 text-[12px] text-fg-subtle">On</legend>
            <div className="flex flex-wrap gap-1">
              {WEEKDAYS.map((d, i) => {
                const on = weekdays.includes(i);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setWeekdays(on ? weekdays.filter((x) => x !== i) : [...weekdays, i].sort())}
                    className={`h-8 w-11 rounded-md border text-[12px] ${on ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-muted hover:border-line-strong'}`}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        {frequency === 'monthly' && (
          <label className="flex items-center gap-2">
            <span className="text-fg-muted">On day</span>
            <input
              type="number"
              min={1}
              max={31}
              value={dayOfMonth}
              onChange={(e) => setDayOfMonth(Math.max(1, Math.min(31, Number(e.target.value) || 1)))}
              className="input h-8 w-16"
              aria-label="Day of month"
            />
            <span className="text-[12px] text-fg-subtle">(the last day in shorter months)</span>
          </label>
        )}
        <p className="text-[13px] text-fg-muted">
          {valid ? (
            <>
              {describeRecurrence(rule)}. Next: <span className="text-fg">{next ? formatDateForDisplay(next, tz, true) : '—'}</span>
            </>
          ) : (
            `Choose at least one day of the ${unit}.`
          )}
        </p>
      </div>
    </Modal>
  );
}
