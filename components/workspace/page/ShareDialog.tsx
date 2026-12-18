'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Globe2, Link2, Loader2, Users, X } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Modal } from '@/components/ui/Modal';
import { copyPageLink } from '@/lib/workspace/client/actions';
import { wsApi } from '@/lib/workspace/client/api';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { memberToken, ROLE_LABEL, teamspaceToken } from '@/lib/workspace/shared/permissions';
import type { Page, PageRole, Permission } from '@/lib/workspace/shared/types';

const ROLES: PageRole[] = ['full_access', 'can_edit', 'can_comment', 'can_view'];

/**
 * Page sharing (notionprd.md §4): explicit permissions for people, teamspaces and the whole
 * workspace, plus whether the page inherits its parent's access. Saved server-side, which
 * recomputes the flattened ACL for the page and its subtree.
 */
export function ShareDialog({ page, open, onClose, canManage }: { page: Page; open: boolean; onClose: () => void; canManage: boolean }) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const members = useWorkspaceStore((s) => s.members);
  const teamspaces = useWorkspaceStore((s) => s.teamspaces);
  const [perms, setPerms] = useState<Permission[]>(page.explicitPermissions || []);
  const [inherit, setInherit] = useState(page.inheritPermissions);
  const [adding, setAdding] = useState('');
  const [addRole, setAddRole] = useState<PageRole>('can_edit');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setPerms(page.explicitPermissions || []);
      setInherit(page.inheritPermissions);
    }
  }, [open, page.explicitPermissions, page.inheritPermissions]);

  const wsToken = workspace ? memberToken(workspace.id) : '';
  const describe = useMemo(() => {
    const byUid = new Map(members.map((m) => [m.uid, m] as const));
    const byTs = new Map(teamspaces.map((t) => [teamspaceToken(t.id), t] as const));
    return (principal: string) => {
      if (principal === wsToken) return { name: `Everyone at ${workspace?.name || 'the workspace'}`, sub: 'All workspace members', kind: 'workspace' as const };
      const ts = byTs.get(principal);
      if (ts) return { name: ts.name, sub: 'Teamspace members', kind: 'teamspace' as const };
      const m = byUid.get(principal);
      return { name: m?.displayName || m?.email || 'Former member', sub: m?.email || '', kind: 'user' as const, photo: m?.photoURL };
    };
  }, [members, teamspaces, wsToken, workspace?.name]);

  const candidates = useMemo(() => {
    const taken = new Set(perms.map((p) => p.principal));
    const out: { id: string; label: string }[] = [];
    if (wsToken && !taken.has(wsToken)) out.push({ id: wsToken, label: `Everyone at ${workspace?.name || 'the workspace'}` });
    for (const t of teamspaces) if (!taken.has(teamspaceToken(t.id))) out.push({ id: teamspaceToken(t.id), label: `${t.name} (teamspace)` });
    for (const m of members) if (m.status === 'active' && !taken.has(m.uid)) out.push({ id: m.uid, label: m.displayName ? `${m.displayName} · ${m.email}` : m.email });
    return out;
  }, [perms, members, teamspaces, wsToken, workspace?.name]);

  const dirty = inherit !== page.inheritPermissions || JSON.stringify(perms) !== JSON.stringify(page.explicitPermissions || []);
  const hasOwner = perms.some((p) => p.role === 'full_access') || (inherit && page.parentType !== 'workspace');

  const save = async () => {
    setSaving(true);
    try {
      await wsApi.pageAction(page.id, { action: 'permissions', explicitPermissions: perms, inheritPermissions: inherit });
      toast.success('Sharing updated.');
      onClose();
    } catch (err) {
      toast.error(err, 'Could not update sharing.');
    } finally {
      setSaving(false);
    }
  };

  const isRow = !!page.databaseId;

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title="Share"
      description={isRow ? 'Database rows share the access of their database.' : `Who can open “${page.title || 'Untitled'}” and its sub-pages.`}
      size="md"
      locked={saving}
      footer={
        <>
          <button type="button" className="btn btn-ghost mr-auto" onClick={() => void copyPageLink(page)}>
            <Link2 className="h-4 w-4" /> Copy link
          </button>
          {canManage && !isRow ? (
            <>
              <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={!dirty || saving || !hasOwner}>
                {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Done
            </button>
          )}
        </>
      }
    >
      {!isRow && canManage && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Person or group to add" className="input flex-1">
            <option value="">Add people, a teamspace or everyone…</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <select value={addRole} onChange={(e) => setAddRole(e.target.value as PageRole)} aria-label="Access level" className="input sm:w-36">
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!adding}
            onClick={() => {
              setPerms((p) => [...p, { principal: adding, role: addRole }]);
              setAdding('');
            }}
          >
            Invite
          </button>
        </div>
      )}

      <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
        {perms.length === 0 && <li className="px-3 py-3 text-sm text-fg-subtle">No one has been given direct access.</li>}
        {perms.map((p, i) => {
          const d = describe(p.principal);
          return (
            <li key={p.principal} className="flex items-center gap-3 px-3 py-2">
              {d.kind === 'user' ? (
                <Avatar name={d.name} src={d.photo || undefined} size="sm" />
              ) : (
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-3 text-fg-muted">
                  {d.kind === 'workspace' ? <Globe2 className="h-3.5 w-3.5" /> : <Users className="h-3.5 w-3.5" />}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-fg">{d.name}</p>
                {d.sub && <p className="truncate text-[12px] text-fg-subtle">{d.sub}</p>}
              </div>
              <select
                value={p.role}
                disabled={!canManage || isRow}
                onChange={(e) => setPerms((list) => list.map((x, j) => (j === i ? { ...x, role: e.target.value as PageRole } : x)))}
                aria-label={`Access for ${d.name}`}
                className="input h-8 w-32 text-[13px]"
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
              {canManage && !isRow && (
                <button type="button" aria-label={`Remove ${d.name}`} onClick={() => setPerms((list) => list.filter((_, j) => j !== i))} className="btn btn-ghost btn-icon btn-sm">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {!isRow && page.parentType !== 'workspace' && (
        <label className="mt-4 flex items-start gap-2.5 text-sm text-fg-muted">
          <input type="checkbox" checked={inherit} disabled={!canManage} onChange={(e) => setInherit(e.target.checked)} className="mt-0.5" />
          <span>
            <span className="text-fg">Inherit access from the parent</span>
            <span className="block text-[12px] text-fg-subtle">Anyone who can open the parent {page.parentType === 'teamspace' ? 'teamspace' : 'page'} can open this page too.</span>
          </span>
        </label>
      )}
      {canManage && !hasOwner && <p className="alert alert-warning mt-3">Give someone Full access, or turn on inheritance, so the page always has an owner.</p>}
      {!canManage && !isRow && <p className="hint mt-3">Only people with Full access can change sharing.</p>}
    </Modal>
  );
}
