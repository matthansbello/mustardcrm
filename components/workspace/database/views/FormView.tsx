'use client';

import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Copy, ExternalLink, FileIcon, Globe, Loader2, Lock, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { MenuItem, MenuLabel, Popover } from '@/components/workspace/ui/Popover';
import { FormSubmitError, formsApi, publicFormUrl } from '@/lib/workspace/client/formsApi';
import { updateView } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { uploadPageFile } from '@/lib/workspace/client/upload';
import { asFiles } from '@/lib/workspace/shared/query';
import type { FileValue, FormField, FormViewConfig, PropertyDef } from '@/lib/workspace/shared/types';
import { resolveFormConfig } from '@/lib/workspace/shared/views/config';
import { formFieldDefs, formUnsupportedReason, isFormEligible, type FormFieldDef } from '@/lib/workspace/shared/views/form';
import { PropertyTypeIcon } from '../PropertyMenus';
import { FormRenderer, SubmitFailure, type SpecialRenderer } from './FormFields';
import { Segmented, type ViewProps } from './shared';

type Tab = 'build' | 'fill' | 'share';

/**
 * Form view (§8.1): build the form (questions from properties, labels, descriptions,
 * required, order), fill it in-app (members with edit access), and share a public link.
 * Every submission creates a row through the server, which re-validates it.
 */
export function FormView({ database, view, editable, workspaceId }: ViewProps) {
  const form = useMemo(() => resolveFormConfig(database, view), [database, view]);
  const [tab, setTab] = useState<Tab>(editable ? 'build' : 'fill');
  const internalFields = useMemo(() => formFieldDefs(database.properties, form, 'internal'), [database.properties, form]);

  /** Save form settings. isPublic / publicToken are carried over unchanged (rules forbid client changes). */
  const save = (patch: Partial<FormViewConfig>) => {
    const next: FormViewConfig = { ...form, ...patch, isPublic: form.isPublic, publicToken: form.publicToken ?? null };
    void updateView(view.id, { form: next }).catch((err) => toast.error(err, 'Could not save the form.'));
  };

  const renderSpecial = makeSpecialRenderer(workspaceId, database.containerPageId);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          label="Form mode"
          value={tab}
          onChange={setTab}
          options={[...(editable ? [{ value: 'build' as const, label: 'Edit form' }] : []), { value: 'fill' as const, label: editable ? 'Fill in' : 'Preview' }, { value: 'share' as const, label: 'Share' }]}
        />
        {form.isPublic && (
          <span className="badge badge-green inline-flex items-center gap-1">
            <Globe className="h-3 w-3" aria-hidden /> Public link on
          </span>
        )}
      </div>

      {tab === 'build' && editable && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <FormBuilder database={database} form={form} onSave={save} />
          <section aria-label="Preview" className="rounded-xl border border-line bg-surface/50 p-5">
            <p className="mb-4 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Preview</p>
            <FormRenderer
              key={JSON.stringify(internalFields)}
              title={form.title}
              description={form.description}
              fields={internalFields}
              audience="internal"
              disabled
              disabledNote="Preview: switch to “Fill in” to submit."
              renderSpecial={renderSpecial}
              onSubmit={async () => ''}
            />
          </section>
        </div>
      )}

      {tab === 'fill' && (
        <div className="mx-auto max-w-2xl rounded-xl border border-line bg-surface/50 p-6">
          <FormRenderer
            title={form.title}
            description={form.description}
            fields={internalFields}
            audience="internal"
            disabled={!editable}
            disabledNote={editable ? undefined : 'You need edit access to this database to submit this form.'}
            renderSpecial={renderSpecial}
            onSubmit={async (answers) => {
              try {
                const res = await formsApi.submitInternal(view.id, answers);
                toast.success('Response recorded.');
                return res.message || form.submitMessage;
              } catch (err) {
                if (err instanceof FormSubmitError) throw new SubmitFailure(err.message, err.errors);
                throw err;
              }
            }}
          />
        </div>
      )}

      {tab === 'share' && <SharePanel viewId={view.id} form={form} editable={editable} database={database} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

function FormBuilder({ database, form, onSave }: { database: ViewProps['database']; form: FormViewConfig; onSave: (patch: Partial<FormViewConfig>) => void }) {
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
  const used = new Set(form.fields.map((f) => f.propertyId));
  const all = database.propertyOrder.map((id) => database.properties[id]).filter((p): p is PropertyDef => !!p);
  const available = all.filter((p) => !used.has(p.id) && isFormEligible(p, 'internal'));
  const unsupported = all.filter((p) => !isFormEligible(p, 'internal'));

  const setFields = (fields: FormField[]) => onSave({ fields });
  const update = (i: number, patch: Partial<FormField>) => setFields(form.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...form.fields];
    const [f] = next.splice(i, 1);
    next.splice(i + d, 0, f);
    setFields(next);
  };

  return (
    <section aria-label="Form settings" className="space-y-4">
      <div className="space-y-2">
        <BlurInput label="Form title" value={form.title} placeholder={database.title || 'Untitled form'} onCommit={(title) => onSave({ title: title.slice(0, 200) })} />
        <BlurInput label="Description" multiline value={form.description} placeholder="What is this form for?" onCommit={(description) => onSave({ description: description.slice(0, 2000) })} />
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-medium text-fg">Questions</h3>
          <button type="button" className="btn btn-secondary btn-sm" disabled={!available.length} onClick={(e) => setAddAnchor(e.currentTarget)}>
            <Plus className="h-3.5 w-3.5" /> Add question
          </button>
        </div>
        <ol className="space-y-2">
          {form.fields.map((f, i) => {
            const prop = database.properties[f.propertyId];
            if (!prop) return null;
            const publicNote = formUnsupportedReason(prop, 'public');
            return (
              <li key={f.propertyId} className="rounded-lg border border-line bg-surface-2 p-3">
                <div className="flex items-center gap-2">
                  <PropertyTypeIcon type={prop.type} />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-fg-muted">{prop.name}</span>
                  <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Move ${prop.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Move ${prop.name} down`} disabled={i === form.fields.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Remove ${prop.name}`} onClick={() => setFields(form.fields.filter((_, j) => j !== i))}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="mt-2 space-y-2">
                  <BlurInput label="Question" value={f.label ?? ''} placeholder={prop.name} onCommit={(label) => update(i, { label: label.slice(0, 300) })} />
                  <BlurInput label="Help text" value={f.description ?? ''} placeholder="Optional" onCommit={(description) => update(i, { description: description.slice(0, 1000) })} />
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-[13px] text-fg-muted">
                      <input type="checkbox" checked={f.required} onChange={(e) => update(i, { required: e.target.checked })} />
                      Required
                    </label>
                    {publicNote && (
                      <span className="text-[12px] text-fg-subtle" title={publicNote}>
                        Internal only: hidden on the public form
                      </span>
                    )}
                    {prop.type === 'files' && !form.allowFileUploads && <span className="text-[12px] text-amber-300">File uploads are off</span>}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
        {form.fields.length === 0 && <p className="rounded-lg border border-dashed border-line-strong p-4 text-center text-[13px] text-fg-subtle">Add questions from this database’s properties.</p>}
        {unsupported.length > 0 && (
          <p className="mt-2 text-[12px] text-fg-subtle">
            Not available as questions (computed or not supported yet): {unsupported.map((p) => p.name).join(', ')}.
          </p>
        )}
      </div>

      <div className="space-y-2 border-t border-line pt-4">
        <BlurInput label="Message after submitting" multiline value={form.submitMessage} placeholder="Thanks! Your response has been recorded." onCommit={(submitMessage) => onSave({ submitMessage: submitMessage.slice(0, 1000) })} />
        <label className="flex items-center gap-2 text-[13px] text-fg-muted">
          <input type="checkbox" checked={form.allowFileUploads} onChange={(e) => onSave({ allowFileUploads: e.target.checked })} />
          Allow file uploads (in-app only; public forms don’t accept files yet)
        </label>
      </div>

      <Popover open={!!addAnchor} anchor={addAnchor} onClose={() => setAddAnchor(null)} width={240}>
        <MenuLabel>Add a question</MenuLabel>
        {available.map((p) => (
          <MenuItem
            key={p.id}
            onClick={() => {
              setAddAnchor(null);
              setFields([...form.fields, { propertyId: p.id, required: false }]);
            }}
          >
            <span className="flex items-center gap-2">
              <PropertyTypeIcon type={p.type} /> {p.name}
            </span>
          </MenuItem>
        ))}
      </Popover>
    </section>
  );
}

function BlurInput({ label, value, placeholder, multiline, onCommit }: { label: string; value: string; placeholder?: string; multiline?: boolean; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  const [prev, setPrev] = useState(value);
  // Follow remote changes when not editing locally.
  if (value !== prev) {
    setPrev(value);
    setV(value);
  }
  const commit = () => {
    if (v !== value) onCommit(v.trim());
  };
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] text-fg-muted">{label}</span>
      {multiline ? (
        <textarea value={v} placeholder={placeholder} rows={2} onChange={(e) => setV(e.target.value)} onBlur={commit} className="input h-auto min-h-16 py-2" />
      ) : (
        <input
          value={v}
          placeholder={placeholder}
          onChange={(e) => setV(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          className="input h-8"
        />
      )}
    </label>
  );
}

// ---------------------------------------------------------------------------
// Internal-only inputs: people and files
// ---------------------------------------------------------------------------

function makeSpecialRenderer(workspaceId: string, containerPageId: string): SpecialRenderer {
  return (field, value, onChange, describedBy) => {
    if (field.type === 'person') return <PersonPicker field={field} value={value} onChange={onChange} describedBy={describedBy} />;
    if (field.type === 'files') return <FilesPicker value={value} onChange={onChange} workspaceId={workspaceId} pageId={containerPageId} />;
    return null;
  };
}

function PersonPicker({ field, value, onChange, describedBy }: { field: FormFieldDef; value: unknown; onChange: (v: unknown) => void; describedBy?: string }) {
  const members = useWorkspaceStore((s) => s.members);
  const [q, setQ] = useState('');
  const selected = Array.isArray(value) ? (value as string[]) : [];
  const list = members.filter((m) => m.status === 'active' && (m.displayName.toLowerCase().includes(q.toLowerCase()) || m.email.toLowerCase().includes(q.toLowerCase())));
  const multi = field.allowMultiple !== false;
  return (
    <div className="rounded-lg border border-line">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people…" aria-label="Search people" aria-describedby={describedBy} className="h-9 w-full border-b border-line bg-transparent px-3 text-sm text-fg outline-none" />
      <ul className="max-h-48 overflow-y-auto p-1">
        {list.map((m) => {
          const on = selected.includes(m.uid);
          return (
            <li key={m.uid}>
              <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-surface-3">
                <input type={multi ? 'checkbox' : 'radio'} name={`person-${field.propertyId}`} checked={on} onChange={() => onChange(multi ? (on ? selected.filter((u) => u !== m.uid) : [...selected, m.uid]) : [m.uid])} />
                <Avatar name={m.displayName} email={m.email} src={m.photoURL} size="sm" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{m.displayName}</span>
                {on && <Check className="h-3.5 w-3.5 text-accent-fg" aria-hidden />}
              </label>
            </li>
          );
        })}
        {list.length === 0 && <li className="px-2 py-2 text-[13px] text-fg-subtle">No matching people.</li>}
      </ul>
    </div>
  );
}

/** Files on internal forms upload into the database container's folder (the row doesn't exist yet). */
function FilesPicker({ value, onChange, workspaceId, pageId }: { value: unknown; onChange: (v: unknown) => void; workspaceId: string; pageId: string }) {
  const files = asFiles(value);
  const [busy, setBusy] = useState(false);
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    try {
      const added: FileValue[] = [];
      for (const f of Array.from(list)) added.push(await uploadPageFile(workspaceId, pageId, f));
      onChange([...files, ...added]);
    } catch (err) {
      toast.error(err, 'Upload failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1">
      {files.map((f) => (
        <div key={f.url} className="flex h-8 items-center gap-2 rounded-md border border-line px-2">
          <FileIcon className="h-3.5 w-3.5 text-fg-subtle" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{f.name}</span>
          <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onChange(files.filter((x) => x.url !== f.url))} className="text-fg-subtle hover:text-rose-300">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <label className="btn btn-secondary btn-sm cursor-pointer">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Upload files
        <input type="file" multiple className="sr-only" disabled={busy} onChange={(e) => void upload(e.target.files)} />
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Share
// ---------------------------------------------------------------------------

function SharePanel({ viewId, form, editable, database }: { viewId: string; form: FormViewConfig; editable: boolean; database: ViewProps['database'] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const link = form.isPublic && form.publicToken ? publicFormUrl(form.publicToken) : null;
  const hidden = form.fields.map((f) => database.properties[f.propertyId]).filter((p): p is PropertyDef => !!p && !isFormEligible(p, 'public'));

  const act = async (action: 'publish' | 'unpublish' | 'rotate') => {
    if (action === 'rotate' && !window.confirm('Create a new link? The current link will stop working.')) return;
    setBusy(action);
    try {
      await formsApi.setPublication(viewId, action);
      toast.success(action === 'publish' ? 'Form published.' : action === 'unpublish' ? 'Public link turned off.' : 'New link created.');
    } catch (err) {
      toast.error(err, 'Could not update sharing.');
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not copy the link.');
    }
  };

  return (
    <div className="max-w-2xl space-y-4 rounded-xl border border-line bg-surface/50 p-5">
      <div className="flex items-start gap-3">
        <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${form.isPublic ? 'bg-emerald-500/15 text-emerald-300' : 'bg-surface-3 text-fg-muted'}`} aria-hidden>
          {form.isPublic ? <Globe className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-fg">{form.isPublic ? 'Anyone with the link can submit' : 'Only members with edit access can submit'}</p>
          <p className="mt-0.5 text-[13px] text-fg-muted">
            {form.isPublic
              ? 'Responses become rows in this database. Visitors can’t see the database or other responses.'
              : 'Publish the form to get a link you can share outside the workspace.'}
          </p>
        </div>
        {editable &&
          (form.isPublic ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void act('unpublish')}>
              {busy === 'unpublish' && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Turn off
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => void act('publish')}>
              {busy === 'publish' && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Publish
            </button>
          ))}
      </div>

      {link && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <input readOnly value={link} aria-label="Public form link" className="input h-9 flex-1 font-mono text-[12px]" onFocus={(e) => e.target.select()} />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy()}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy'}
            </button>
            <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-icon btn-sm" aria-label="Open the public form">
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
          {editable && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void act('rotate')}>
              {busy === 'rotate' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Create a new link
            </button>
          )}
        </div>
      )}

      {hidden.length > 0 && (
        <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13px] text-fg-muted">
          Hidden on the public form: {hidden.map((p) => p.name).join(', ')}. People and file questions only work in-app (public file uploads aren’t supported yet).
        </p>
      )}
      {!editable && <p className="text-[12px] text-fg-subtle">Only members with edit access can change sharing.</p>}
    </div>
  );
}
