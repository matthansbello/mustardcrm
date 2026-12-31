'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Check, Database, FileText, LayoutTemplate, Loader2, Repeat, Trash2, Users } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { templatesApi } from '@/lib/workspace/client/templatesApi';
import { PageIcon } from '@/components/workspace/PageIcon';
import { importExportApi } from '@/lib/workspace/client/importExportApi';
import type { WorkspaceTemplateSummary } from '@/lib/workspace/shared/importExport';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import { TEMPLATE_CATEGORY_LABEL, TEMPLATES, templatePreview, type TemplateDefinition } from '@/lib/workspace/shared/templates';
import type { TemplateSummary } from '@/lib/workspace/shared/types';

type InstallParent = Exclude<ParentRef, { type: 'database' }>;

interface Props {
  open: boolean;
  onClose: () => void;
  /** Default install location (e.g. the current teamspace or page). Databases aren't allowed. */
  parent?: ParentRef;
}

const VIEW_LABEL: Record<string, string> = {
  table: 'Table',
  board: 'Board',
  list: 'List',
  calendar: 'Calendar',
  timeline: 'Timeline',
  gallery: 'Gallery',
  chart: 'Chart',
  form: 'Form',
};

const PROGRESS_STEPS = ['Creating pages…', 'Setting up databases…', 'Adding properties and views…', 'Writing sample rows…', 'Filling in page content…'];

const parentKey = (p: InstallParent) => (p.type === 'private' ? 'private' : `${p.type}:${p.id}`);

export function TemplateGallery({ open, onClose, parent }: Props) {
  const router = useRouter();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const member = useWorkspaceStore((s) => s.member);
  const teamspaces = useWorkspaceStore((s) => s.teamspaces);
  const pages = useWorkspaceStore((s) => s.pages);
  const upsertPage = useWorkspaceStore((s) => s.upsertPage);

  const [category, setCategory] = useState<TemplateSummary['category'] | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [location, setLocation] = useState<string>('private');
  const [installing, setInstalling] = useState(false);
  // Phase 4: pages saved as workspace templates ("Save as template" in the page menu).
  const [wsTemplates, setWsTemplates] = useState<WorkspaceTemplateSummary[] | null>(null);
  const [selectedWsId, setSelectedWsId] = useState<string | null>(null);
  const members = useWorkspaceStore((s) => s.members);
  const [step, setStep] = useState(0);

  // Where a template can go: the suggested parent, Private, and teamspaces the user is in.
  const locations = useMemo(() => {
    const out: { key: string; label: string; icon: string; parent: InstallParent }[] = [];
    if (parent?.type === 'page') {
      const host = pages[parent.id];
      out.push({ key: parentKey(parent), label: `Inside “${host?.title || 'Untitled'}”`, icon: host?.icon?.type === 'emoji' ? host.icon.value : '📄', parent });
    }
    out.push({ key: 'private', label: 'Private', icon: '🔒', parent: { type: 'private' } });
    if (member && member.role !== 'guest') {
      const mine = teamspaces
        .filter((t) => !t.archivedAt && (t.memberIds?.includes(member.uid) || member.teamspaceIds?.includes(t.id)))
        .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
      for (const t of mine) out.push({ key: `teamspace:${t.id}`, label: t.name, icon: t.icon || '👥', parent: { type: 'teamspace', id: t.id } });
    }
    return out;
  }, [parent, pages, member, teamspaces]);

  // Reset when (re)opened; preselect the suggested location.
  useEffect(() => {
    if (!open) return;
    setSelectedId(null);
    setCategory('all');
    setInstalling(false);
    setSelectedWsId(null);
    importExportApi
      .listTemplates()
      .then((r) => setWsTemplates(r.templates))
      .catch(() => setWsTemplates([]));
    const suggested = parent && parent.type !== 'database' ? parentKey(parent) : null;
    setLocation(suggested && locations.some((l) => l.key === suggested) ? suggested : 'private');
    // Only on open: `locations` changes as the store streams in and must not reset a choice.
  }, [open]);

  // Cycle the progress label while the server works (it's a single request).
  useEffect(() => {
    if (!installing) return;
    setStep(0);
    const timer = setInterval(() => setStep((s) => Math.min(s + 1, PROGRESS_STEPS.length - 1)), 900);
    return () => clearInterval(timer);
  }, [installing]);

  const categories = useMemo(() => [...new Set(TEMPLATES.map((t) => t.category))], []);
  const visible = TEMPLATES.filter((t) => category === 'all' || t.category === category);
  const selected = selectedId ? TEMPLATES.find((t) => t.id === selectedId) ?? null : null;
  const selectedWs = selectedWsId ? wsTemplates?.find((t) => t.id === selectedWsId) ?? null : null;
  const anySelected = !!(selected || selectedWs);

  const removeWs = async (t: WorkspaceTemplateSummary) => {
    if (!window.confirm(`Delete the workspace template “${t.title}”? Pages already created from it stay.`)) return;
    setInstalling(true);
    try {
      await importExportApi.deleteTemplate(t.id);
      setWsTemplates((list) => (list || []).filter((x) => x.id !== t.id));
      setSelectedWsId(null);
      toast.success('Template deleted.');
    } catch (err) {
      toast.error(err, 'Could not delete the template.');
    } finally {
      setInstalling(false);
    }
  };

  const install = async () => {
    if ((!selected && !selectedWs) || !workspace) return;
    const target = locations.find((l) => l.key === location) ?? locations.find((l) => l.key === 'private');
    if (!target) return;
    setInstalling(true);
    try {
      if (selectedWs) {
        const { page } = await importExportApi.useTemplate(selectedWs.id, target.parent);
        upsertPage(page);
        toast.success(`${selectedWs.title} is ready.`);
        onClose();
        router.push(pageHref(workspace.id, page.id));
        return;
      }
      if (!selected) return;
      const { rootPageId, page } = await templatesApi.install(selected.id, target.parent);
      upsertPage(page);
      toast.success(`${selected.name} is ready.`);
      onClose();
      router.push(pageHref(workspace.id, rootPageId));
    } catch (err) {
      toast.error(err, 'Could not install the template.');
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      locked={installing}
      size="lg"
      title={selected ? selected.name : selectedWs ? selectedWs.title : 'Templates'}
      description={selected ? selected.description : selectedWs ? selectedWs.description || 'A workspace template.' : 'Start from a ready-made setup. Everything it creates is yours to edit.'}
      footer={
        anySelected ? (
          <>
            <button
              type="button"
              className="btn btn-ghost btn-sm mr-auto"
              onClick={() => {
                setSelectedId(null);
                setSelectedWsId(null);
              }}
              disabled={installing}
            >
              <ArrowLeft className="h-4 w-4" /> All templates
            </button>
            {selectedWs?.canDelete && (
              <button type="button" className="btn btn-ghost btn-sm text-rose-300" onClick={() => void removeWs(selectedWs)} disabled={installing}>
                <Trash2 className="h-4 w-4" /> Delete
              </button>
            )}
            <label className="sr-only" htmlFor="template-location">Add to</label>
            <select id="template-location" className="input h-8 w-auto min-w-40 py-0 text-sm" value={location} onChange={(e) => setLocation(e.target.value)} disabled={installing}>
              {locations.map((l) => (
                <option key={l.key} value={l.key}>
                  {l.icon} {l.label}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void install()} disabled={installing || !workspace}>
              {installing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {installing ? 'Installing…' : 'Use template'}
            </button>
          </>
        ) : undefined
      }
    >
      {selected ? (
        <TemplateDetail template={selected} installing={installing} progress={PROGRESS_STEPS[step]} />
      ) : selectedWs ? (
        <div className="space-y-4">
          {installing && (
            <div className="alert alert-info" role="status" aria-live="polite">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
              <span>Copying pages…</span>
            </div>
          )}
          <div className="flex items-center gap-3">
            <PageIcon icon={selectedWs.icon} size={28} isDatabase={selectedWs.isDatabase} />
            <div className="min-w-0 text-[13px] text-fg-muted">
              Saved by {members.find((m) => m.uid === selectedWs.savedBy)?.displayName || 'a former member'} on {new Date(selectedWs.savedAt).toLocaleDateString()}
            </div>
          </div>
          {selectedWs.preview ? (
            <p className="whitespace-pre-line rounded-lg border border-line bg-surface-2/40 p-3 text-sm text-fg-muted">{selectedWs.preview}…</p>
          ) : (
            <p className="text-sm text-fg-subtle">{selectedWs.isDatabase ? 'A database with its views and rows.' : 'No preview available.'}</p>
          )}
          <p className="text-[12px] text-fg-subtle">Using it copies the page with its sub-pages and databases to the location you pick.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Template categories">
            {(['all', ...categories] as const).map((c) => (
              <button
                key={c}
                type="button"
                role="tab"
                aria-selected={category === c}
                onClick={() => setCategory(c)}
                className={`h-7 rounded-md border px-2.5 text-[13px] font-medium transition-colors ${
                  category === c ? 'border-accent/40 bg-accent-soft text-accent-fg' : 'border-line bg-surface-2 text-fg-muted hover:text-fg'
                }`}
              >
                {c === 'all' ? 'All' : TEMPLATE_CATEGORY_LABEL[c]}
              </button>
            ))}
          </div>
          <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {visible.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(t.id)}
                  className="card flex h-full w-full items-start gap-3 p-3.5 text-left transition-colors hover:border-line-strong hover:bg-surface-2"
                >
                  <span className="mt-0.5 text-2xl leading-none" aria-hidden>{t.icon}</span>
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="font-medium text-fg">{t.name}</span>
                      <span className="badge badge-neutral">{TEMPLATE_CATEGORY_LABEL[t.category]}</span>
                    </span>
                    <span className="mt-1 line-clamp-2 block text-[13px] text-fg-muted">{t.description}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <section aria-labelledby="ws-templates-heading" className="border-t border-line pt-4">
            <h3 id="ws-templates-heading" className="mb-2 flex items-center gap-1.5 font-sans text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
              <Users className="h-3.5 w-3.5" /> Workspace templates
            </h3>
            {wsTemplates === null ? (
              <div className="flex items-center gap-2 text-sm text-fg-subtle">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : wsTemplates.length === 0 ? (
              <p className="text-[13px] text-fg-subtle">None yet. Save any page as a template from its ••• menu.</p>
            ) : (
              <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {wsTemplates.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedWsId(t.id)}
                      className="card flex h-full w-full items-start gap-3 p-3.5 text-left transition-colors hover:border-line-strong hover:bg-surface-2"
                    >
                      <span className="mt-0.5 leading-none" aria-hidden>
                        <PageIcon icon={t.icon} size={22} isDatabase={t.isDatabase} />
                      </span>
                      <span className="min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-medium text-fg">{t.title}</span>
                          <span className="badge badge-blue">Workspace</span>
                        </span>
                        <span className="mt-1 line-clamp-2 block text-[13px] text-fg-muted">{t.description || t.preview || 'Saved from a page.'}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

function TemplateDetail({ template, installing, progress }: { template: TemplateDefinition; installing: boolean; progress: string }) {
  const preview = useMemo(() => templatePreview(template), [template]);
  return (
    <div className="space-y-5">
      {installing && (
        <div className="alert alert-info" role="status" aria-live="polite">
          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
          <span>{progress}</span>
        </div>
      )}

      <div className="flex flex-wrap gap-2 text-[13px] text-fg-muted">
        <span className="badge badge-neutral">
          <FileText className="h-3 w-3" /> {preview.totals.pages} {preview.totals.pages === 1 ? 'page' : 'pages'}
        </span>
        <span className="badge badge-neutral">
          <Database className="h-3 w-3" /> {preview.totals.databases} {preview.totals.databases === 1 ? 'database' : 'databases'}
        </span>
        <span className="badge badge-neutral">
          <LayoutTemplate className="h-3 w-3" /> {preview.totals.rows} sample rows
        </span>
      </div>

      <section>
        <h3 className="mb-2 font-sans text-[11px] font-medium uppercase tracking-wider text-fg-subtle">Pages</h3>
        <ul className="rounded-lg border border-line bg-surface-2/40 py-1">
          {preview.pages.map((p) => (
            <li key={p.key} className="flex items-center gap-2 px-3 py-1 text-sm text-fg" style={{ paddingLeft: 12 + p.depth * 16 }}>
              <span aria-hidden>{p.icon || '📄'}</span>
              <span className="truncate">{p.title}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2.5">
        <h3 className="font-sans text-[11px] font-medium uppercase tracking-wider text-fg-subtle">Databases</h3>
        {preview.databases.map((d) => (
          <div key={d.key} className="rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span aria-hidden>{d.icon || '🗃️'}</span>
              <span className="font-medium text-fg">{d.title}</span>
              {d.inline && <span className="badge badge-neutral">Inline</span>}
              <span className="ml-auto text-xs text-fg-subtle">
                {d.sampleRows} sample {d.sampleRows === 1 ? 'row' : 'rows'}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {d.properties.map((p) => (
                <span key={p.name} className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-xs text-fg-muted" title={p.type}>
                  {p.name}
                  <span className="text-fg-subtle">· {p.type}</span>
                </span>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-fg-subtle">
              <span>Views:</span>
              {d.views.map((v) => (
                <span key={v.name} className="badge badge-blue">
                  {v.name}
                  {v.name.toLowerCase() !== (VIEW_LABEL[v.type] || v.type).toLowerCase() && <span className="opacity-70">· {VIEW_LABEL[v.type] || v.type}</span>}
                </span>
              ))}
            </div>
            {d.rowTemplates.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-fg-subtle">
                <span>Row templates:</span>
                {d.rowTemplates.map((t) => (
                  <span key={t.title} className="badge badge-neutral">
                    {t.recurring && <Repeat className="h-3 w-3" aria-label="Repeats" />}
                    {t.title}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}
