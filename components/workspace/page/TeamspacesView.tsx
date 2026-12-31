'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Boxes, Crown, Loader2, Plus, Search, UserMinus } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Avatar } from '@/components/ui/Avatar';
import { TeamspaceAiToggle } from '@/components/workspace/ai/TeamspaceAiToggle';
import { wsApi } from '@/lib/workspace/client/api';
import { selectMemberName, useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { APP_NAME, GENERAL_TEAMSPACE_SUFFIX } from '@/lib/workspace/shared/config';
import type { TeamspaceActionInput } from '@/lib/workspace/shared/schemas';
import { bySortKey } from '@/lib/workspace/shared/sortKey';
import type { PageRole, Teamspace, TeamspaceVisibility } from '@/lib/workspace/shared/types';

const VISIBILITY: Record<TeamspaceVisibility, { label: string; hint: string }> = {
  open: { label: 'Open', hint: 'Anyone in the workspace can see and join it.' },
  closed: { label: 'Closed', hint: 'Anyone can see it; owners add members or approve requests.' },
  private: { label: 'Private', hint: 'Only members (and workspace admins) know it exists.' },
};

const ROLES: { id: PageRole; label: string }[] = [
  { id: 'full_access', label: 'Full access' },
  { id: 'can_edit', label: 'Can edit' },
  { id: 'can_comment', label: 'Can comment' },
  { id: 'can_view', label: 'Can view' },
];

const isGeneral = (t: Teamspace) => t.id === `${t.workspaceId}_${GENERAL_TEAMSPACE_SUFFIX}`;

export function TeamspacesView() {
  const teamspaces = useWorkspaceStore((s) => s.teamspaces);
  const member = useWorkspaceStore((s) => s.member);
  const params = useSearchParams();
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState<string | null>(params.get('teamspace'));
  const [busy, setBusy] = useState<string | null>(null);
  const isAdmin = member?.role === 'owner' || member?.role === 'admin';

  useEffect(() => {
    document.title = `Teamspaces · ${APP_NAME}`;
  }, []);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return [...teamspaces].filter((t) => !t.archivedAt && (!s || `${t.name} ${t.description}`.toLowerCase().includes(s))).sort(bySortKey);
  }, [teamspaces, q]);

  const act = async (t: Teamspace, input: TeamspaceActionInput, done: string) => {
    setBusy(t.id);
    try {
      await wsApi.teamspaceAction(t.id, input);
      toast.success(done);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  const managed = teamspaces.find((t) => t.id === managing) || null;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-8">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-fg">
          <Boxes className="h-5 w-5 text-fg-muted" /> Teamspaces
        </h1>
        {member?.role !== 'guest' && (
          <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => setCreating(true)}>
            <Plus className="h-3.5 w-3.5" /> New teamspace
          </button>
        )}
      </div>
      <p className="hint mt-1">Teamspaces group pages by team. Pages in a teamspace are shared with its members using the teamspace’s default access.</p>

      <div className="relative mt-5">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search teamspaces" aria-label="Search teamspaces" className="input pl-9" />
      </div>

      <ul className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface">
        {shown.map((t) => {
          const mine = (member?.teamspaceIds || []).includes(t.id);
          const owner = (t.ownerIds || []).includes(member?.uid || '') || isAdmin;
          return (
            <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <span aria-hidden className="text-xl">{t.icon || '🏢'}</span>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm font-medium text-fg">
                  {t.name}
                  <span className={`badge ${t.visibility === 'open' ? 'badge-green' : t.visibility === 'closed' ? 'badge-neutral' : 'badge-violet'}`}>{VISIBILITY[t.visibility].label}</span>
                  {mine && <span className="badge badge-blue">Joined</span>}
                </p>
                <p className="truncate text-[12px] text-fg-subtle">
                  {t.description || VISIBILITY[t.visibility].hint} · {t.memberIds.length} member{t.memberIds.length === 1 ? '' : 's'}
                </p>
              </div>
              <div className="flex gap-1.5">
                {owner && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setManaging(t.id)}>
                    Manage
                  </button>
                )}
                {mine ? (
                  !isGeneral(t) && (
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy === t.id} onClick={() => void act(t, { action: 'leave' }, `You left ${t.name}.`)}>
                      Leave
                    </button>
                  )
                ) : t.visibility === 'open' || isAdmin ? (
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy === t.id} onClick={() => void act(t, { action: 'join' }, `You joined ${t.name}.`)}>
                    {busy === t.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Join
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy === t.id}
                    onClick={() => void act(t, { action: 'requestAccess', message: window.prompt('Add a note for the owners (optional)') || undefined }, 'Request sent to the teamspace owners.')}
                  >
                    Request to join
                  </button>
                )}
              </div>
            </li>
          );
        })}
        {!shown.length && <li className="px-4 py-8 text-center text-sm text-fg-subtle">No teamspaces match.</li>}
      </ul>

      {creating && <CreateTeamspaceDialog onClose={() => setCreating(false)} />}
      {managed && <ManageTeamspaceDialog teamspace={managed} onClose={() => setManaging(null)} />}
    </div>
  );
}

function CreateTeamspaceDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('🏢');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<TeamspaceVisibility>('open');
  const [role, setRole] = useState<PageRole>('can_edit');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await wsApi.createTeamspace({ name: name.trim(), icon: icon || '🏢', description, visibility, defaultPageRole: role });
      toast.success(`${name.trim()} created.`);
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      isOpen
      onClose={onClose}
      title="New teamspace"
      description="You’ll be its owner. Add people after it’s created."
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!name.trim() || busy} onClick={() => void submit()}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Create
          </button>
        </>
      }
    >
      <TeamspaceFields {...{ name, setName, icon, setIcon, description, setDescription, visibility, setVisibility, role, setRole }} />
    </Modal>
  );
}

function TeamspaceFields(p: {
  name: string;
  setName: (v: string) => void;
  icon: string;
  setIcon: (v: string) => void;
  description: string;
  setDescription: (v: string) => void;
  visibility: TeamspaceVisibility;
  setVisibility: (v: TeamspaceVisibility) => void;
  role: PageRole;
  setRole: (v: PageRole) => void;
  lockVisibility?: boolean;
}) {
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <div className="w-16">
          <label className="label" htmlFor="ts-icon">Icon</label>
          <input id="ts-icon" className="input text-center" maxLength={4} value={p.icon} onChange={(e) => p.setIcon(e.target.value)} />
        </div>
        <div className="flex-1">
          <label className="label" htmlFor="ts-name">Name</label>
          <input id="ts-name" className="input" autoFocus maxLength={80} value={p.name} onChange={(e) => p.setName(e.target.value)} placeholder="e.g. Marketing" />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="ts-desc">Description</label>
        <input id="ts-desc" className="input" maxLength={500} value={p.description} onChange={(e) => p.setDescription(e.target.value)} placeholder="What this team works on" />
      </div>
      <fieldset disabled={p.lockVisibility}>
        <legend className="label">Who can find it</legend>
        <div className="mt-1 space-y-1.5">
          {(Object.keys(VISIBILITY) as TeamspaceVisibility[]).map((v) => (
            <label key={v} className="flex cursor-pointer items-start gap-2 rounded-md border border-line p-2.5 has-[:checked]:border-accent/60 has-[:checked]:bg-accent-soft">
              <input type="radio" name="ts-vis" checked={p.visibility === v} onChange={() => p.setVisibility(v)} className="mt-0.5" />
              <span>
                <span className="block text-sm text-fg">{VISIBILITY[v].label}</span>
                <span className="block text-[12px] text-fg-muted">{VISIBILITY[v].hint}</span>
              </span>
            </label>
          ))}
        </div>
        {p.lockVisibility && <p className="hint mt-1">The General teamspace is always open.</p>}
      </fieldset>
      <div>
        <label className="label" htmlFor="ts-role">Members’ default access to its pages</label>
        <select id="ts-role" className="input" value={p.role} onChange={(e) => p.setRole(e.target.value as PageRole)}>
          {ROLES.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function ManageTeamspaceDialog({ teamspace: t, onClose }: { teamspace: Teamspace; onClose: () => void }) {
  const members = useWorkspaceStore((s) => s.members);
  const [name, setName] = useState(t.name);
  const [icon, setIcon] = useState(t.icon || '🏢');
  const [description, setDescription] = useState(t.description || '');
  const [visibility, setVisibility] = useState<TeamspaceVisibility>(t.visibility);
  const [role, setRole] = useState<PageRole>(t.defaultPageRole || 'can_edit');
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const general = isGeneral(t);

  const run = async (input: TeamspaceActionInput, done?: string) => {
    setBusy(true);
    try {
      await wsApi.teamspaceAction(t.id, input);
      if (done) toast.success(done);
      return true;
    } catch (err) {
      toast.error(err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    const ok = await run({ action: 'update', name: name.trim(), icon, description, visibility: general ? undefined : visibility, defaultPageRole: role }, 'Teamspace updated.');
    if (ok) onClose();
  };

  const inTs = members.filter((m) => t.memberIds.includes(m.uid));
  const addable = members.filter((m) => m.status === 'active' && m.role !== 'guest' && !t.memberIds.includes(m.uid));
  const owners = t.ownerIds || [];

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="lg"
      title={`${t.icon || '🏢'} ${t.name}`}
      description="Settings and members"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn btn-primary" disabled={!name.trim() || busy} onClick={() => void save()}>
            Save changes
          </button>
        </>
      }
    >
      <TeamspaceFields {...{ name, setName, icon, setIcon, description, setDescription, visibility, setVisibility, role, setRole }} lockVisibility={general} />
      {role !== t.defaultPageRole && <p className="alert alert-info mt-3 text-[13px]">Saving updates members’ access on every top-level page in this teamspace.</p>}
      <TeamspaceAiToggle teamspace={t} />

      <h3 className="mt-6 text-sm font-semibold text-fg">Members · {inTs.length}</h3>
      {!general && (
        <div className="mt-2 flex gap-2">
          <select className="input flex-1" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Add a member">
            <option value="">Add a member…</option>
            {addable.map((m) => (
              <option key={m.uid} value={m.uid}>
                {m.displayName || m.email}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!adding || busy}
            onClick={() => void run({ action: 'addMembers', uids: [adding] }, `${selectMemberName(members, adding)} added.`).then((ok) => ok && setAdding(''))}
          >
            Add
          </button>
        </div>
      )}
      <ul className="mt-2 max-h-72 divide-y divide-line overflow-y-auto">
        {inTs.map((m) => {
          const isOwner = owners.includes(m.uid);
          return (
            <li key={m.uid} className="flex items-center gap-3 py-2">
              <Avatar name={m.displayName} email={m.email} src={m.photoURL} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-fg">{m.displayName || m.email}</p>
                <p className="truncate text-[12px] text-fg-subtle">{m.email}</p>
              </div>
              <button
                type="button"
                className={`btn btn-ghost btn-sm ${isOwner ? 'text-amber-300' : ''}`}
                aria-pressed={isOwner}
                disabled={busy}
                onClick={() => void run({ action: 'setOwner', uid: m.uid, owner: !isOwner })}
              >
                <Crown className="h-3.5 w-3.5" /> {isOwner ? 'Owner' : 'Make owner'}
              </button>
              {!general && (
                <button type="button" aria-label={`Remove ${m.displayName}`} className="btn btn-ghost btn-icon btn-sm" disabled={busy} onClick={() => void run({ action: 'removeMember', uid: m.uid }, `${m.displayName || m.email} removed.`)}>
                  <UserMinus className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
