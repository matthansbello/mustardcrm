'use client';

import React, { useMemo, useState } from 'react';
import { ArrowLeft, Check, Copy, KeyRound, Trash2 } from 'lucide-react';
import { FilterEditor, countConditions } from '@/components/workspace/database/FilterSortEditors';
import { Popover, usePopover } from '@/components/workspace/ui/Popover';
import { automationsApi } from '@/lib/workspace/client/automationsApi';
import { useViews } from '@/lib/workspace/client/hooks';
import { toast } from '@/lib/workspace/client/toast';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { nextCronRuns, validateCron } from '@/lib/workspace/core/automations/cron';
import { PAGELESS_TRIGGERS, PAGE_ACTIONS } from '@/lib/workspace/core/automations/engine';
import { DEFAULT_TIMEZONE } from '@/lib/workspace/shared/config';
import { formulaQuerySchema } from '@/lib/workspace/shared/formula/apply';
import type { Automation, AutomationAction, AutomationTrigger, Database, FilterCondition, FilterGroup, Page } from '@/lib/workspace/shared/types';
import { ALL_ACTION_TYPES, ActionListEditor } from './ActionEditors';
import { SCHEDULE_PRESETS, TIMEZONES, TRIGGER_LABEL } from './labels';
import { Toggle } from './Toggle';

const field = 'input h-8 text-[13px]';

interface Draft {
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  conditions: FilterGroup | null;
  actions: AutomationAction[];
}

function defaultTrigger(type: AutomationTrigger['type'], database: Database): AutomationTrigger {
  const first = (pred: (t: string) => boolean) => database.propertyOrder.find((id) => database.properties[id] && pred(database.properties[id].type)) || '';
  switch (type) {
    case 'page_added':
      return { type };
    case 'property_edited':
      return { type, propertyId: first((t) => t !== 'button' && t !== 'title') || database.titlePropertyId, condition: null };
    case 'date_arrives':
      return { type, propertyId: first((t) => t === 'date'), offsetDays: 0, time: '09:00' };
    case 'scheduled':
      return { type, cron: '0 9 * * 1-5', timezone: DEFAULT_TIMEZONE };
    case 'form_submitted':
      return { type, viewId: null };
    case 'button_clicked':
      return { type, propertyId: first((t) => t === 'button') || null };
    case 'webhook':
      return { type };
  }
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">{label}</h3>
      {children}
    </section>
  );
}

/** "When … If … Then …" editor for one automation (new when `automation` is null). */
export function AutomationBuilder({
  database,
  container,
  automation,
  editable,
  onClose,
}: {
  database: Database;
  container: Page;
  automation: Automation | null;
  editable: boolean;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() =>
    automation
      ? { name: automation.name, enabled: automation.enabled, trigger: automation.trigger, conditions: automation.conditions, actions: automation.actions }
      : { name: '', enabled: true, trigger: defaultTrigger('page_added', database), conditions: null, actions: [] }
  );
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(automation?.id ?? null);
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const conditionsPop = usePopover();

  const pageless = PAGELESS_TRIGGERS.includes(draft.trigger.type);
  const allowed = pageless ? ALL_ACTION_TYPES.filter((t) => !PAGE_ACTIONS.includes(t)) : ALL_ACTION_TYPES;
  const set = (patch: Partial<Draft>) => {
    setError(null);
    setDraft((d) => ({ ...d, ...patch }));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const body = { name: draft.name, trigger: draft.trigger, conditions: pageless ? null : draft.conditions, actions: draft.actions, enabled: draft.enabled };
      if (savedId) {
        const res = await automationsApi.action(savedId, { action: 'update', ...body });
        if (res.webhookUrl) setWebhookUrl(res.webhookUrl);
        toast.success('Automation saved.');
        if (!res.webhookUrl) onClose();
      } else {
        const res = await automationsApi.create({ databaseId: database.id, ...body });
        setSavedId(res.automation.id);
        toast.success('Automation created.');
        if (res.webhookUrl) setWebhookUrl(res.webhookUrl);
        else onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the automation.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!savedId || !window.confirm('Delete this automation? Its run history is kept for 30 days.')) return;
    try {
      await automationsApi.action(savedId, { action: 'delete' });
      toast.show('Automation deleted.');
      onClose();
    } catch (err) {
      toast.error(err, 'Could not delete the automation.');
    }
  };

  const rotate = async () => {
    if (!savedId || !window.confirm('Create a new secret URL? The current URL stops working immediately.')) return;
    try {
      const res = await automationsApi.action(savedId, { action: 'rotateSecret' });
      setWebhookUrl(res.webhookUrl ?? null);
    } catch (err) {
      toast.error(err, 'Could not create a new URL.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <button type="button" className="btn btn-ghost btn-sm -ml-2" onClick={onClose}>
          <ArrowLeft className="h-3.5 w-3.5" /> All automations
        </button>
        <span className="ml-auto flex items-center gap-2 text-[13px] text-fg-muted">
          {draft.enabled ? 'On' : 'Off'}
          <Toggle checked={draft.enabled} disabled={!editable} onChange={(enabled) => set({ enabled })} label="Automation on" />
        </span>
      </div>

      <fieldset disabled={!editable || saving} className="min-w-0 space-y-5">
        <input value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder="Untitled automation" aria-label="Automation name" className="input text-[15px] font-medium" />

        <Section label="When">
          <TriggerEditor database={database} container={container} trigger={draft.trigger} onChange={(trigger) => set({ trigger, ...(PAGELESS_TRIGGERS.includes(trigger.type) ? { conditions: null } : {}) })} />
          {draft.trigger.type === 'webhook' && (
            <div className="space-y-2 rounded-lg border border-line bg-surface-2 p-3 text-[13px]">
              {webhookUrl ? (
                <WebhookUrlBox url={webhookUrl} />
              ) : (
                <p className="text-fg-muted">
                  {savedId ? 'The secret URL was shown when the automation was created. Lost it? Create a new one.' : 'Save to get a secret URL. Send it a JSON POST; fields named like a property fill that property.'}
                </p>
              )}
              {savedId && editable && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={rotate}>
                  <KeyRound className="h-3.5 w-3.5" /> New secret URL
                </button>
              )}
            </div>
          )}
        </Section>

        {!pageless && (
          <Section label="If (optional)">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-secondary btn-sm" onClick={conditionsPop.toggle}>
                {countConditions(draft.conditions) ? `Only pages matching ${countConditions(draft.conditions)} filter${countConditions(draft.conditions) === 1 ? '' : 's'}` : 'Every page'}
              </button>
              {countConditions(draft.conditions) > 0 && <ConditionsPreview database={database} filter={draft.conditions} />}
            </div>
            <Popover open={conditionsPop.open} anchor={conditionsPop.anchor} onClose={conditionsPop.close}>
              <FilterEditor filter={draft.conditions} schema={formulaQuerySchema(database.properties)} order={database.propertyOrder} onChange={(conditions) => set({ conditions })} readOnly={!editable} />
            </Popover>
          </Section>
        )}

        <Section label="Then">
          <ActionListEditor actions={draft.actions} onChange={(actions) => set({ actions })} database={database} allowed={allowed} readOnly={!editable} showBodyHint={draft.trigger.type === 'webhook'} />
        </Section>
      </fieldset>

      {error && <div className="alert alert-error">{error}</div>}

      {editable && (
        <div className="flex items-center gap-2 border-t border-line pt-4">
          {savedId && (
            <button type="button" className="btn btn-ghost btn-sm text-rose-300" onClick={remove}>
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          )}
          <span className="ml-auto" />
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={saving}>
            {webhookUrl ? 'Done' : 'Cancel'}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving || !draft.actions.length}>
            {saving ? 'Saving…' : savedId ? 'Save' : 'Create automation'}
          </button>
        </div>
      )}
    </div>
  );
}

function WebhookUrlBox({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1.5">
      <p className="font-medium text-amber-200">Copy this URL now — it won’t be shown again.</p>
      <div className="flex items-center gap-1.5">
        <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className={`${field} font-mono text-[12px]`} aria-label="Webhook URL" />
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={async () => {
            await navigator.clipboard.writeText(url).catch(() => undefined);
            setCopied(true);
          }}
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="hint">POST JSON to it (or send the secret in an x-webhook-secret header and drop it from the URL).</p>
    </div>
  );
}

function ConditionsPreview({ database, filter }: { database: Database; filter: FilterGroup | null }) {
  const [result, setResult] = useState<string | null>(null);
  return (
    <span className="flex items-center gap-2 text-[12px] text-fg-muted">
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={async () => {
          try {
            const r = await automationsApi.preview({ databaseId: database.id, filter });
            setResult(`${r.count} of ${r.total} pages match now${r.pages.length ? `: ${r.pages.slice(0, 5).map((p) => p.title || 'Untitled').join(', ')}${r.count > 5 ? '…' : ''}` : ''}`);
          } catch (err) {
            toast.error(err, 'Could not preview the pages.');
          }
        }}
      >
        Preview affected pages
      </button>
      {result && <span className="truncate">{result}</span>}
    </span>
  );
}

function TriggerEditor({ database, container, trigger, onChange }: { database: Database; container: Page; trigger: AutomationTrigger; onChange: (t: AutomationTrigger) => void }) {
  const props = database.propertyOrder.map((id) => database.properties[id]).filter(Boolean);
  const views = useViews(database.id, container.id);
  const formViews = (views.data || []).filter((v) => v.type === 'form');
  const conditionPop = usePopover();
  const workspaceTz = useWorkspaceStore((s) => s.workspace?.settings?.timezone || DEFAULT_TIMEZONE);

  const typeSelect = (
    <select aria-label="Trigger" value={trigger.type} onChange={(e) => onChange(defaultTrigger(e.target.value as AutomationTrigger['type'], database))} className={`${field} w-[200px]`}>
      {(Object.keys(TRIGGER_LABEL) as AutomationTrigger['type'][]).map((t) => (
        <option key={t} value={t}>
          {TRIGGER_LABEL[t]}
        </option>
      ))}
    </select>
  );

  switch (trigger.type) {
    case 'page_added':
      return <div className="flex flex-wrap items-center gap-2">{typeSelect}<span className="text-[13px] text-fg-muted">to this database</span></div>;

    case 'property_edited': {
      const prop = database.properties[trigger.propertyId];
      const conditionGroup: FilterGroup | null = trigger.condition ? { kind: 'group', id: 'trigger', conjunction: 'and', children: [trigger.condition] } : null;
      return (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {typeSelect}
            <select aria-label="Property" value={trigger.propertyId} onChange={(e) => onChange({ ...trigger, propertyId: e.target.value, condition: null })} className={`${field} w-[180px]`}>
              {props
                .filter((p) => p.type !== 'button')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
            {prop && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={conditionPop.toggle}>
                {trigger.condition ? 'Only when it matches a value' : 'Any change'}
              </button>
            )}
          </div>
          {prop && (
            <Popover open={conditionPop.open} anchor={conditionPop.anchor} onClose={conditionPop.close}>
              <FilterEditor
                filter={conditionGroup}
                schema={{ [prop.id]: formulaQuerySchema(database.properties)[prop.id] ?? prop }}
                order={[prop.id]}
                onChange={(g) => onChange({ ...trigger, condition: (g?.children.find((c) => c.kind === 'condition') as FilterCondition | undefined) ?? null })}
              />
              <p className="hint px-3 pb-2">Only the first condition is used: the automation runs when {prop.name} changes to a matching value.</p>
            </Popover>
          )}
        </div>
      );
    }

    case 'date_arrives': {
      const dateProps = props.filter((p) => p.type === 'date' || p.type === 'created_time' || p.type === 'last_edited_time');
      const off = trigger.offsetDays || 0;
      return (
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-fg-muted">
          {typeSelect}
          <select aria-label="Date property" value={trigger.propertyId} onChange={(e) => onChange({ ...trigger, propertyId: e.target.value })} className={`${field} w-[160px]`}>
            {!trigger.propertyId && <option value="">Choose a date…</option>}
            {dateProps.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <input type="number" min={0} max={365} aria-label="Days" value={Math.abs(off)} onChange={(e) => onChange({ ...trigger, offsetDays: Math.min(365, Math.max(0, Number(e.target.value) || 0)) * (off > 0 ? 1 : -1) })} className={`${field} w-16`} />
          <select aria-label="Before or after" value={off > 0 ? 'after' : 'before'} onChange={(e) => onChange({ ...trigger, offsetDays: Math.abs(off) * (e.target.value === 'after' ? 1 : -1) })} className={`${field} w-[150px]`}>
            <option value="before">days before (0 = on the day)</option>
            <option value="after">days after</option>
          </select>
          at
          <input type="time" aria-label="Time" value={trigger.time || '09:00'} onChange={(e) => onChange({ ...trigger, time: e.target.value || '09:00' })} className={`${field} w-[110px]`} />
          <span className="text-fg-subtle">({workspaceTz})</span>
        </div>
      );
    }

    case 'scheduled':
      return <ScheduleEditor trigger={trigger} onChange={onChange} typeSelect={typeSelect} />;

    case 'form_submitted':
      return (
        <div className="flex flex-wrap items-center gap-2">
          {typeSelect}
          <select aria-label="Form" value={trigger.viewId || ''} onChange={(e) => onChange({ ...trigger, viewId: e.target.value || null })} className={`${field} w-[200px]`}>
            <option value="">Any form in this database</option>
            {formViews.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>
      );

    case 'button_clicked': {
      const buttons = props.filter((p) => p.type === 'button');
      return (
        <div className="flex flex-wrap items-center gap-2">
          {typeSelect}
          <select aria-label="Button" value={trigger.propertyId || ''} onChange={(e) => onChange({ ...trigger, propertyId: e.target.value || null })} className={`${field} w-[200px]`}>
            <option value="">Any button property</option>
            {buttons.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {!buttons.length && <span className="text-[12px] text-fg-subtle">Add a Button property to click.</span>}
        </div>
      );
    }

    case 'webhook':
      return <div className="flex flex-wrap items-center gap-2">{typeSelect}</div>;
  }
}

function ScheduleEditor({ trigger, onChange, typeSelect }: { trigger: Extract<AutomationTrigger, { type: 'scheduled' }>; onChange: (t: AutomationTrigger) => void; typeSelect: React.ReactNode }) {
  const preset = SCHEDULE_PRESETS.find((p) => p.cron === trigger.cron);
  const [custom, setCustom] = useState(!preset);
  const problem = validateCron(trigger.cron);
  const upcoming = useMemo(() => (problem ? [] : nextCronRuns(trigger.cron, trigger.timezone, new Date(), 3)), [trigger.cron, trigger.timezone, problem]);
  const fmt = (d: Date) => d.toLocaleString(undefined, { timeZone: trigger.timezone, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {typeSelect}
        <select
          aria-label="Schedule"
          value={custom ? 'custom' : trigger.cron}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustom(true);
            else {
              setCustom(false);
              onChange({ ...trigger, cron: e.target.value });
            }
          }}
          className={`${field} w-[220px]`}
        >
          {SCHEDULE_PRESETS.map((p) => (
            <option key={p.cron} value={p.cron}>
              {p.label}
            </option>
          ))}
          <option value="custom">Custom (cron)…</option>
        </select>
        <select aria-label="Time zone" value={trigger.timezone} onChange={(e) => onChange({ ...trigger, timezone: e.target.value })} className={`${field} w-[170px]`}>
          {[...new Set([trigger.timezone, ...TIMEZONES])].map((tz) => (
            <option key={tz} value={tz}>
              {tz}
            </option>
          ))}
        </select>
      </div>
      {custom && (
        <div>
          <input value={trigger.cron} onChange={(e) => onChange({ ...trigger, cron: e.target.value })} placeholder="minute hour day month weekday, e.g. 0 9 * * 1-5" className={`${field} max-w-[320px] font-mono`} aria-label="Cron expression" />
          {problem && <p className="hint text-rose-300">{problem}</p>}
        </div>
      )}
      {upcoming.length > 0 && <p className="hint">Next: {upcoming.map(fmt).join(' · ')}</p>}
    </div>
  );
}
