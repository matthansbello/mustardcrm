'use client';

import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Sparkles, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { aiErrorMessage } from '@/lib/workspace/client/aiApi';
import { aiGenerateApi, type DatabaseProposal } from '@/lib/workspace/client/aiGenerateApi';
import { refreshAiStatus } from '@/lib/workspace/client/aiStatus';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';
import { PROPERTY_TYPE_LABEL } from '@/lib/workspace/shared/properties';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { Page } from '@/lib/workspace/shared/types';

const EXAMPLES = ['Content calendar for our blog and social channels', 'Customer onboarding tracker with owners and due dates', 'Reading list with genres, ratings and status'];
const VIEW_LABEL: Record<string, string> = { table: 'Table', board: 'Board', list: 'List', calendar: 'Calendar', timeline: 'Timeline', gallery: 'Gallery' };

/**
 * "Generate a database from a description" (notionprd.md §9.2.4): AI proposes a schema, views
 * and sample rows; the user reviews (and trims) the preview, picks where it goes, and only
 * then is anything created (through the template installer, so placement and permissions are
 * exactly those of a template).
 */
export function AiGenerateDatabaseDialog({ parent, onCreated, onClose }: { parent?: ParentRef; onCreated?: (page: Page) => void; onClose: () => void }) {
  const router = useRouter();
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const member = useWorkspaceStore((s) => s.member);
  const teamspaces = useWorkspaceStore((s) => s.teamspaces);
  const pages = useWorkspaceStore((s) => s.pages);
  const upsertPage = useWorkspaceStore((s) => s.upsertPage);

  const [description, setDescription] = useState('');
  const [proposal, setProposal] = useState<DatabaseProposal | null>(null);
  const [withRows, setWithRows] = useState(true);
  const [busy, setBusy] = useState<'propose' | 'create' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const locations = useMemo(() => {
    const out: { key: string; label: string; parent: ParentRef }[] = [];
    if (parent?.type === 'page') out.push({ key: `page:${parent.id}`, label: `Inside “${pages[parent.id]?.title || 'Untitled'}”`, parent });
    out.push({ key: 'private', label: 'Private', parent: { type: 'private' } });
    if (member && member.role !== 'guest') {
      for (const t of teamspaces.filter((x) => !x.archivedAt && (x.memberIds?.includes(member.uid) || member.teamspaceIds?.includes(x.id)))) {
        out.push({ key: `teamspace:${t.id}`, label: t.name, parent: { type: 'teamspace', id: t.id } });
      }
    }
    return out;
  }, [parent, pages, member, teamspaces]);
  const [location, setLocation] = useState(locations[0]?.key ?? 'private');

  const propose = async () => {
    if (description.trim().length < 3) return;
    setBusy('propose');
    setError(null);
    try {
      const { proposal: p } = await aiGenerateApi.proposeDatabase(description.trim());
      setProposal(p);
    } catch (err) {
      setError(aiErrorMessage(err));
      void refreshAiStatus();
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!proposal) return;
    const target = locations.find((l) => l.key === location)?.parent ?? { type: 'private' as const };
    setBusy('create');
    setError(null);
    try {
      const { rootPageId, page } = await aiGenerateApi.createDatabase(withRows ? proposal : { ...proposal, rows: [] }, target);
      upsertPage(page);
      onCreated?.(page);
      toast.success(`“${proposal.title}” created.`);
      onClose();
      router.push(pageHref(workspaceId, rootPageId));
    } catch (err) {
      setError(aiErrorMessage(err));
      setBusy(null);
    }
  };

  const removeProperty = (name: string) =>
    setProposal((p) =>
      p && {
        ...p,
        properties: p.properties.filter((x) => x.name !== name),
        views: p.views.map((v) => (v.groupBy === name || v.dateProperty === name ? { name: v.name, type: 'table' as const } : v)),
        rows: p.rows.map((r) => ({ ...r, values: Object.fromEntries(Object.entries(r.values).filter(([k]) => k !== name)) })),
      }
    );

  const footer = proposal ? (
    <>
      <button type="button" className="btn btn-ghost" onClick={() => setProposal(null)} disabled={!!busy}>
        Back
      </button>
      <button type="button" className="btn btn-primary" onClick={() => void create()} disabled={!!busy || !proposal.title.trim()}>
        {busy === 'create' ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Create database
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn-ghost" onClick={onClose}>
        Cancel
      </button>
      <button type="button" className="btn btn-primary" onClick={() => void propose()} disabled={!!busy || description.trim().length < 3}>
        {busy === 'propose' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Generate preview
      </button>
    </>
  );

  return (
    <Modal isOpen onClose={onClose} size="lg" title="Generate a database with AI" description="Describe what you want to track. You’ll see a preview before anything is created." footer={footer}>
      {!proposal ? (
        <div>
          <textarea
            className="input min-h-[96px] w-full resize-y"
            autoFocus
            maxLength={2000}
            value={description}
            placeholder="e.g. Track our hiring pipeline: candidates, role, stage, interviewer and next step date"
            aria-label="Describe the database"
            onChange={(e) => setDescription(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void propose();
            }}
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {EXAMPLES.map((ex) => (
              <button key={ex} type="button" className="badge badge-neutral hover:text-fg" onClick={() => setDescription(ex)}>
                {ex}
              </button>
            ))}
          </div>
          {busy === 'propose' && (
            <p className="mt-4 flex items-center gap-2 text-sm text-fg-muted" aria-live="polite">
              <Loader2 className="h-4 w-4 animate-spin" /> Designing the database…
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <span className="text-2xl" aria-hidden>
              {proposal.icon}
            </span>
            <input className="input flex-1 font-semibold" value={proposal.title} maxLength={120} aria-label="Database title" onChange={(e) => setProposal({ ...proposal, title: e.target.value })} />
          </div>
          {proposal.description && <p className="text-[13px] text-fg-muted">{proposal.description}</p>}

          <div>
            <h3 className="text-[12px] font-medium uppercase tracking-wider text-fg-subtle">Properties</h3>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              <li className="badge badge-blue">{proposal.titleName} · Title</li>
              {proposal.properties.map((p) => (
                <li key={p.name} className="badge badge-neutral flex items-center gap-1" title={p.options?.join(', ')}>
                  {p.name} · {PROPERTY_TYPE_LABEL[p.type]}
                  {p.options?.length ? ` (${p.options.length})` : ''}
                  <button type="button" aria-label={`Remove ${p.name}`} className="ml-0.5 text-fg-subtle hover:text-fg" onClick={() => removeProperty(p.name)}>
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className="text-[12px] font-medium uppercase tracking-wider text-fg-subtle">Views</h3>
            <p className="mt-1 text-[13px] text-fg">
              {proposal.views.map((v) => `${v.name} (${VIEW_LABEL[v.type] ?? v.type}${v.groupBy ? ` by ${v.groupBy}` : ''}${v.dateProperty ? ` on ${v.dateProperty}` : ''})`).join(' · ')}
            </p>
          </div>

          {proposal.rows.length > 0 && (
            <div>
              <label className="flex items-center gap-2 text-[12px] font-medium uppercase tracking-wider text-fg-subtle">
                <input type="checkbox" checked={withRows} onChange={(e) => setWithRows(e.target.checked)} /> Sample rows ({proposal.rows.length})
              </label>
              {withRows && (
                <div className="mt-2 overflow-x-auto rounded-lg border border-line">
                  <table className="w-full text-left text-[12px]">
                    <thead className="bg-surface-2 text-fg-subtle">
                      <tr>
                        <th className="px-2 py-1.5 font-medium">{proposal.titleName}</th>
                        {proposal.properties.slice(0, 4).map((p) => (
                          <th key={p.name} className="px-2 py-1.5 font-medium">
                            {p.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {proposal.rows.map((r, i) => (
                        <tr key={i} className="border-t border-line">
                          <td className="px-2 py-1.5 text-fg">{r.title}</td>
                          {proposal.properties.slice(0, 4).map((p) => {
                            const v = r.values[p.name];
                            return (
                              <td key={p.name} className="px-2 py-1.5 text-fg-muted">
                                {v === undefined ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? '✓' : '') : String(v)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <label className="block text-[12px] text-fg-muted">
            Create in
            <select className="input mt-1" value={location} onChange={(e) => setLocation(e.target.value)}>
              {locations.map((l) => (
                <option key={l.key} value={l.key}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {error && (
        <p className="alert alert-error mt-3 text-[13px]" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
