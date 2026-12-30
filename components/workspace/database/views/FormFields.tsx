'use client';

import React, { useId, useRef, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { OPTION_CHIP_CLASS } from '@/lib/workspace/shared/properties';
import type { SelectOption } from '@/lib/workspace/shared/types';
import { HONEYPOT_FIELD, validateSubmission, type FormAudience, type FormFieldDef } from '@/lib/workspace/shared/views/form';

/**
 * Inputs for form questions, shared by the in-app form and the public form page. This file
 * must stay free of workspace-store imports: the public page has no signed-in workspace.
 * Person / files questions (internal only) are rendered by the caller via `renderSpecial`.
 */

export type SpecialRenderer = (field: FormFieldDef, value: unknown, onChange: (v: unknown) => void, describedBy: string | undefined) => React.ReactNode;

function OptionLabel({ option }: { option: SelectOption }) {
  return (
    <span className={`inline-flex h-6 max-w-full items-center truncate rounded-md border px-2 text-[13px] ${OPTION_CHIP_CLASS[option.color] || OPTION_CHIP_CLASS.default}`}>
      <span className="truncate">{option.name}</span>
    </span>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');

/** datetime-local value ↔ ISO instant (the visitor's own time zone). */
function isoToLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function DateInput({ id, field, value, onChange, describedBy, disabled }: { id: string; field: FormFieldDef; value: unknown; onChange: (v: unknown) => void; describedBy?: string; disabled?: boolean }) {
  const current = typeof value === 'string' ? value : '';
  if (!field.includeTime) {
    return <input id={id} type="date" className="input max-w-xs" value={current} disabled={disabled} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <input
      id={id}
      type="datetime-local"
      className="input max-w-xs"
      value={current ? isoToLocalInput(current) : ''}
      disabled={disabled}
      aria-describedby={describedBy}
      onChange={(e) => {
        const d = new Date(e.target.value);
        onChange(e.target.value && !Number.isNaN(d.getTime()) ? d.toISOString() : '');
      }}
    />
  );
}

export function FormFieldInput({
  field,
  value,
  onChange,
  error,
  disabled,
  renderSpecial,
}: {
  field: FormFieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  error?: string;
  disabled?: boolean;
  renderSpecial?: SpecialRenderer;
}) {
  const id = useId();
  const descId = field.description ? `${id}-desc` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [descId, errId].filter(Boolean).join(' ') || undefined;
  const isGroup = field.type === 'select' || field.type === 'status' || field.type === 'multi_select' || field.type === 'person' || field.type === 'files';

  const label = (
    <>
      {field.label}
      {field.required && (
        <span className="ml-0.5 text-rose-300" aria-hidden>
          *
        </span>
      )}
      {field.required && <span className="sr-only"> (required)</span>}
    </>
  );

  let input: React.ReactNode;
  switch (field.type) {
    case 'title':
    case 'url':
    case 'email':
    case 'phone':
      input = (
        <input
          id={id}
          type={field.type === 'email' ? 'email' : field.type === 'url' ? 'url' : field.type === 'phone' ? 'tel' : 'text'}
          inputMode={field.type === 'phone' ? 'tel' : undefined}
          autoComplete={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : field.type === 'url' ? 'url' : 'off'}
          className="input"
          value={typeof value === 'string' ? value : ''}
          disabled={disabled}
          maxLength={field.type === 'title' ? 2000 : 2048}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          aria-required={field.required}
          onChange={(e) => onChange(e.target.value)}
        />
      );
      break;
    case 'text':
      input = (
        <textarea
          id={id}
          rows={4}
          className="input h-auto min-h-24 py-2"
          value={typeof value === 'string' ? value : ''}
          disabled={disabled}
          maxLength={10_000}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          aria-required={field.required}
          onChange={(e) => onChange(e.target.value)}
        />
      );
      break;
    case 'number':
      input = (
        <input
          id={id}
          type="number"
          inputMode="decimal"
          step="any"
          className="input max-w-xs"
          value={typeof value === 'string' || typeof value === 'number' ? value : ''}
          disabled={disabled}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          aria-required={field.required}
          onChange={(e) => onChange(e.target.value)}
        />
      );
      break;
    case 'date':
      input = <DateInput id={id} field={field} value={value} onChange={onChange} describedBy={describedBy} disabled={disabled} />;
      break;
    case 'checkbox':
      input = (
        <label className="flex items-center gap-2 text-sm text-fg">
          <input id={id} type="checkbox" checked={value === true} disabled={disabled} aria-describedby={describedBy} onChange={(e) => onChange(e.target.checked)} />
          {label}
        </label>
      );
      break;
    case 'select':
    case 'status':
    case 'multi_select': {
      const multi = field.type === 'multi_select';
      const selected = multi ? (Array.isArray(value) ? (value as string[]) : []) : typeof value === 'string' ? [value] : [];
      input = (
        <div className="flex flex-wrap gap-1.5">
          {(field.options ?? []).map((o) => {
            const on = selected.includes(o.id);
            return (
              <label key={o.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 ${on ? 'border-accent/60 bg-accent-soft' : 'border-line hover:border-line-strong'}`}>
                <input
                  type={multi ? 'checkbox' : 'radio'}
                  name={id}
                  checked={on}
                  disabled={disabled}
                  onChange={() => {
                    if (multi) onChange(on ? selected.filter((s) => s !== o.id) : [...selected, o.id]);
                    else onChange(o.id);
                  }}
                />
                <OptionLabel option={o} />
              </label>
            );
          })}
          {!field.required && !multi && selected.length > 0 && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => onChange('')}>
              Clear
            </button>
          )}
          {(field.options ?? []).length === 0 && <p className="text-[13px] text-fg-subtle">No options yet.</p>}
        </div>
      );
      break;
    }
    default:
      input = renderSpecial ? renderSpecial(field, value, onChange, describedBy) : <p className="text-[13px] text-fg-subtle">This question isn’t available here.</p>;
  }

  const body = (
    <>
      {field.description && (
        <p id={descId} className="mb-2 whitespace-pre-line text-[13px] text-fg-muted">
          {field.description}
        </p>
      )}
      {input}
      {error && (
        <p id={errId} role="alert" className="mt-1.5 text-[13px] text-rose-300">
          {error}
        </p>
      )}
    </>
  );

  if (field.type === 'checkbox') return <div>{body}</div>;
  if (isGroup) {
    return (
      <fieldset aria-describedby={describedBy} aria-invalid={!!error}>
        <legend className="mb-1.5 text-sm font-medium text-fg">{label}</legend>
        {body}
      </fieldset>
    );
  }
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-fg">
        {label}
      </label>
      {body}
    </div>
  );
}

/** Answers with blanks dropped; checkboxes always answered (false). */
function cleanAnswers(fields: FormFieldDef[], answers: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = answers[f.propertyId];
    if (f.type === 'checkbox') out[f.propertyId] = v === true;
    else if (v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)) out[f.propertyId] = v;
  }
  return out;
}

export class SubmitFailure extends Error {
  constructor(
    message: string,
    public errors: Record<string, string> = {}
  ) {
    super(message);
  }
}

/**
 * A complete form: header, questions, honeypot (public), submit and the thank-you state.
 * `onSubmit` resolves with the confirmation message or throws SubmitFailure.
 */
export function FormRenderer({
  title,
  description,
  fields,
  audience,
  onSubmit,
  disabled,
  disabledNote,
  renderSpecial,
  footer,
}: {
  title: string;
  description: string;
  fields: FormFieldDef[];
  audience: FormAudience;
  onSubmit: (answers: Record<string, unknown>, honeypot: string) => Promise<string>;
  disabled?: boolean;
  disabledNote?: string;
  renderSpecial?: SpecialRenderer;
  footer?: React.ReactNode;
}) {
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const honeypot = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled || busy) return;
    const clean = cleanAnswers(fields, answers);
    const check = validateSubmission(fields, clean, { audience });
    if (!check.ok) {
      setErrors(check.errors);
      setFormError(check.message);
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"] input, [aria-invalid="true"]')?.focus());
      return;
    }
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      const message = await onSubmit(clean, honeypot.current?.value ?? '');
      setDone(message || 'Thanks! Your response has been recorded.');
      setAnswers({});
    } catch (err) {
      if (err instanceof SubmitFailure) {
        setErrors(err.errors);
        setFormError(err.message);
      } else setFormError(err instanceof Error ? err.message : 'Could not submit the form.');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="py-10 text-center" role="status">
        <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-400" aria-hidden />
        <p className="mx-auto mt-3 max-w-md whitespace-pre-line text-base text-fg">{done}</p>
        <button type="button" className="btn btn-secondary btn-sm mt-5" onClick={() => setDone(null)}>
          Submit another response
        </button>
      </div>
    );
  }

  return (
    <form ref={formRef} onSubmit={(e) => void submit(e)} noValidate className="space-y-6">
      <header>
        <h2 className="font-display text-2xl font-bold text-fg">{title || 'Untitled form'}</h2>
        {description && <p className="mt-2 whitespace-pre-line text-sm text-fg-muted">{description}</p>}
      </header>
      {fields.length === 0 && <p className="text-sm text-fg-subtle">This form has no questions yet.</p>}
      {fields.map((f) => (
        <FormFieldInput
          key={f.propertyId}
          field={f}
          value={answers[f.propertyId]}
          error={errors[f.propertyId]}
          disabled={disabled}
          renderSpecial={renderSpecial}
          onChange={(v) => {
            setAnswers((a) => ({ ...a, [f.propertyId]: v }));
            if (errors[f.propertyId])
              setErrors((prev) => {
                const next = { ...prev };
                delete next[f.propertyId];
                return next;
              });
          }}
        />
      ))}
      {audience === 'public' && (
        // Honeypot: hidden from people and assistive tech; bots that fill every field get dropped.
        <div aria-hidden className="absolute -left-[10000px] h-px w-px overflow-hidden">
          <label>
            Leave this empty
            <input ref={honeypot} type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" defaultValue="" />
          </label>
        </div>
      )}
      {formError && (
        <p role="alert" className="alert alert-error">
          {formError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={disabled || busy || fields.length === 0}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Submit
        </button>
        {disabledNote && <p className="text-[13px] text-fg-subtle">{disabledNote}</p>}
      </div>
      {footer}
    </form>
  );
}
