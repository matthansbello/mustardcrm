'use client';

import React, { useState } from 'react';
import { Loader2, Plus, Sparkles, Trash2 } from 'lucide-react';
import { Toggle } from '@/components/workspace/automations/Toggle';
import { aiAutofillApi, useLatestAutofillJob } from '@/lib/workspace/client/aiAutofillApi';
import { aiErrorMessage } from '@/lib/workspace/client/aiApi';
import { useAiStatus } from '@/lib/workspace/client/aiStatus';
import { toast } from '@/lib/workspace/client/toast';
import { TRANSLATE_LANGUAGES } from '@/lib/workspace/core/ai/prompts';
import { AI_AUTOFILL_TASKS, isAllowedAutofillSource } from '@/lib/workspace/shared/aiAutofill';
import { COLORS, nextColor, OPTION_DOT_CLASS, PROPERTY_TYPE_LABEL } from '@/lib/workspace/shared/properties';
import { shortId } from '@/lib/workspace/shared/ids';
import type { AiAutofillTask, Database, PropertyDef, SelectOption } from '@/lib/workspace/shared/types';

type AutofillDef = PropertyDef & { type: 'ai_autofill' };

/**
 * Settings of an AI autofill property, shown in its column menu (notionprd.md §9.2.3): task,
 * sources (relations, rollups and formulas are left out so no other database's content can
 * reach this row's prompt), page content, instructions, language, classify options,
 * auto-update and "Fill all rows" with live progress.
 */
export function AiAutofillSettings({
  database,
  prop,
  editable,
  onChange,
}: {
  database: Database;
  prop: AutofillDef;
  editable: boolean;
  onChange: (next: AutofillDef) => void;
}) {
  const status = useAiStatus();
  const set = (patch: Partial<AutofillDef>) => onChange({ ...prop, ...patch });
  const sources = database.propertyOrder
    .map((id) => database.properties[id])
    .filter((p): p is PropertyDef => !!p && p.id !== prop.id && p.type !== 'title' && isAllowedAutofillSource(p));
  const selected = new Set(prop.sourcePropertyIds ?? []);
  const toggleSource = (id: string) => set({ sourcePropertyIds: selected.has(id) ? prop.sourcePropertyIds.filter((x) => x !== id) : [...(prop.sourcePropertyIds ?? []), id] });

  return (
    <div className="space-y-2 px-2 pb-2 pt-1 text-[13px]" onClick={(e) => e.stopPropagation()}>
      {status && !status.available && (
        <p className="alert alert-info text-[12px]">
          {!status.enabled ? 'AI is turned off for this workspace.' : !status.configured ? 'AI is not set up yet.' : 'AI features are for workspace members.'} Values won’t be generated.
        </p>
      )}

      <label className="block">
        <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Task</span>
        <select
          className="input h-8 w-full text-[13px]"
          value={prop.task}
          disabled={!editable}
          onChange={(e) => {
            const task = e.target.value as AiAutofillTask;
            set({ task, ...(task === 'classify' && !prop.options?.length ? { options: [] } : {}), ...(task === 'translate' && !prop.language ? { language: 'English' } : {}) });
          }}
        >
          {AI_AUTOFILL_TASKS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        <span className="mt-0.5 block text-[11px] text-fg-subtle">{AI_AUTOFILL_TASKS.find((t) => t.id === prop.task)?.hint}</span>
      </label>

      {prop.task === 'translate' && (
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Language</span>
          <select className="input h-8 w-full text-[13px]" value={prop.language || 'English'} disabled={!editable} onChange={(e) => set({ language: e.target.value })}>
            {TRANSLATE_LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </label>
      )}

      {prop.task === 'classify' && <ClassifyOptions options={prop.options ?? []} editable={editable} onChange={(options) => set({ options })} />}

      <div>
        <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Read from</span>
        <p className="mb-1 text-[11px] text-fg-subtle">The row’s title is always included.</p>
        <div className="max-h-40 space-y-0.5 overflow-y-auto">
          {sources.map((p) => (
            <label key={p.id} className="flex h-7 items-center gap-2 rounded-md px-1 text-fg-muted hover:bg-surface-3">
              <input type="checkbox" disabled={!editable} checked={selected.has(p.id)} onChange={() => toggleSource(p.id)} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <span className="text-[11px] text-fg-subtle">{PROPERTY_TYPE_LABEL[p.type]}</span>
            </label>
          ))}
          {sources.length === 0 && <p className="px-1 text-[12px] text-fg-subtle">No other properties to read from.</p>}
        </div>
        <label className="mt-1 flex h-7 items-center gap-2 rounded-md px-1 text-fg-muted hover:bg-surface-3">
          <input type="checkbox" disabled={!editable} checked={prop.includePageContent} onChange={(e) => set({ includePageContent: e.target.checked })} />
          Page content
        </label>
      </div>

      <label className="block">
        <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Instructions {prop.task === 'custom' ? '' : '(optional)'}</span>
        <textarea
          key={prop.id}
          defaultValue={prop.instructions || ''}
          disabled={!editable}
          rows={3}
          maxLength={2000}
          placeholder={prop.task === 'custom' ? 'e.g. Suggest the next step for this deal in one sentence.' : 'e.g. Keep it under 15 words.'}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v !== (prop.instructions || '')) set({ instructions: v || undefined });
          }}
          className="input min-h-[64px] w-full resize-y py-1.5 text-[13px]"
        />
      </label>

      <div className="flex items-center justify-between gap-2">
        <span className="text-fg-muted">
          Auto-update
          <span className="block text-[11px] text-fg-subtle">Regenerate when the sources change</span>
        </span>
        <Toggle checked={prop.autoUpdate !== false} disabled={!editable} onChange={(on) => set({ autoUpdate: on })} label="Auto-update" />
      </div>

      {editable && status?.available && <FillAllRows database={database} prop={prop} />}
    </div>
  );
}

function ClassifyOptions({ options, editable, onChange }: { options: SelectOption[]; editable: boolean; onChange: (o: SelectOption[]) => void }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const name = draft.trim().slice(0, 100);
    if (!name || options.some((o) => o.name.toLowerCase() === name.toLowerCase())) return;
    onChange([...options, { id: shortId(), name, color: nextColor(options) }]);
    setDraft('');
  };
  return (
    <div>
      <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Categories</span>
      <div className="space-y-0.5">
        {options.map((o, i) => (
          <div key={o.id} className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!editable}
              aria-label={`Change colour of ${o.name}`}
              onClick={() => onChange(options.map((x, j) => (j === i ? { ...x, color: COLORS[(COLORS.indexOf(x.color) + 1) % COLORS.length] } : x)))}
              className={`h-3 w-3 shrink-0 rounded-full ${OPTION_DOT_CLASS[o.color]}`}
            />
            <input
              defaultValue={o.name}
              disabled={!editable}
              aria-label="Category name"
              onBlur={(e) => {
                const name = e.target.value.trim();
                if (name && name !== o.name) onChange(options.map((x, j) => (j === i ? { ...x, name } : x)));
              }}
              className="input h-7 flex-1 text-[13px]"
            />
            {editable && (
              <button type="button" aria-label={`Delete ${o.name}`} onClick={() => onChange(options.filter((_, j) => j !== i))} className="text-fg-subtle hover:text-rose-300">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>
      {editable && (
        <div className="mt-1 flex gap-1">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            placeholder="Add a category"
            aria-label="New category"
            className="input h-7 flex-1 text-[13px]"
          />
          <button type="button" className="btn btn-secondary btn-sm" onClick={add} aria-label="Add category">
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {options.length === 0 && <p className="mt-1 text-[11px] text-fg-subtle">Add the categories the AI may choose from.</p>}
    </div>
  );
}

function FillAllRows({ database, prop }: { database: Database; prop: AutofillDef }) {
  const job = useLatestAutofillJob(database.id, prop.id);
  const [busy, setBusy] = useState(false);
  const active = job && (job.status === 'queued' || job.status === 'running');

  const start = async (force: boolean) => {
    setBusy(true);
    try {
      await aiAutofillApi.fillAll(database.id, prop.id, force);
    } catch (err) {
      toast.error(aiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (!job) return;
    await aiAutofillApi.cancel(job.id).catch((err) => toast.error(aiErrorMessage(err)));
  };

  const pct = job && job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;
  return (
    <div className="border-t border-line pt-2">
      {active ? (
        <div className="space-y-1.5" aria-live="polite">
          <div className="flex items-center justify-between text-[12px] text-fg-muted">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3 w-3 animate-spin" /> Filling rows… {job.done}/{job.total}
            </span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void cancel()}>
              Stop
            </button>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : (
        <>
          <div className="flex gap-1">
            <button type="button" disabled={busy} className="btn btn-secondary btn-sm flex-1" onClick={() => void start(false)}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Fill all rows
            </button>
            <button type="button" disabled={busy} className="btn btn-ghost btn-sm" onClick={() => void start(true)} title="Regenerate every row, even ones that are up to date">
              Regenerate all
            </button>
          </div>
          {job && job.status !== 'queued' && job.status !== 'running' && (
            <p className={`mt-1 text-[11px] ${job.status === 'failed' ? 'text-rose-300' : 'text-fg-subtle'}`}>
              {job.status === 'done' && `Last run: ${job.filled} filled, ${job.skipped} already up to date${job.failed ? `, ${job.failed} failed` : ''}.`}
              {job.status === 'cancelled' && `Stopped after ${job.done} rows.`}
              {job.status === 'failed' && (job.error || 'The last run failed.')}
            </p>
          )}
        </>
      )}
    </div>
  );
}
