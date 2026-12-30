'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Lock, UserPlus, X } from 'lucide-react';
import type { Contact, User } from '@/types';
import { useAuthStore } from '@/lib/store/useAuthStore';
import { getTeammates } from '@/lib/services/team';
import { setContactAccess } from '@/lib/services/contacts';
import { canManageContact } from '@/lib/services/contactAccess';
import { Avatar } from '@/components/ui/Avatar';

/**
 * "Who can see this contact": its owner, the teammates it's shared with, and (always) admins.
 * The owner and admins can share, unshare and hand the contact to someone else (ADR-021).
 */
export function ContactAccess({ contact }: { contact: Contact }) {
  const { user, organization } = useAuthStore();
  const [team, setTeam] = useState<User[]>([]);
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!organization?.id) return;
    let live = true;
    getTeammates(organization.id).then((t) => live && setTeam(t.filter((u) => u.status === 'active')));
    return () => {
      live = false;
    };
  }, [organization?.id]);

  const byId = useMemo(() => new Map(team.map((u) => [u.id, u])), [team]);
  const sharedWith = (contact.visibleTo || []).filter((id) => id !== contact.ownerId);
  const manage = canManageContact(contact);
  const candidates = team.filter((u) => u.id !== contact.ownerId && !sharedWith.includes(u.id) && u.role !== 'admin');

  const save = async (next: { ownerId: string; sharedWith: string[] }) => {
    if (!organization?.id) return;
    setBusy(true);
    setError(null);
    try {
      await setContactAccess(organization.id, contact.id, next);
      setAdding(false);
      setPick('');
    } catch (err) {
      setError(err instanceof Error && /permission/i.test(err.message) ? 'Only the contact’s owner or an admin can change who sees it.' : 'Could not update sharing. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const label = (id: string) => {
    const u = byId.get(id);
    if (!u) return 'Former teammate';
    return `${u.displayName || u.email}${id === user?.id ? ' (you)' : ''}`;
  };

  const owner = byId.get(contact.ownerId);

  return (
    <section className="mt-6" aria-labelledby="contact-access">
      <h3 id="contact-access" className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-fg-subtle font-sans">
        <Lock className="h-3 w-3" />
        Who can see this contact
      </h3>
      {error && <p className="mt-2 text-sm text-rose-300">{error}</p>}
      <ul className="mt-2 space-y-1.5">
        <li className="flex items-center gap-2.5 text-sm">
          <Avatar name={owner?.displayName} email={owner?.email} src={owner?.photoURL} size="sm" />
          <span className="min-w-0 flex-1 truncate text-fg">{label(contact.ownerId)}</span>
          {manage && team.length > 1 ? (
            <select
              aria-label="Owner"
              className="input h-7 w-auto py-0 text-xs"
              value={contact.ownerId}
              disabled={busy}
              onChange={(e) => {
                const ownerId = e.target.value;
                // The previous owner keeps access unless removed afterwards.
                void save({ ownerId, sharedWith: [...new Set([...sharedWith, contact.ownerId])].filter((id) => id !== ownerId) });
              }}
            >
              {team.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.id === contact.ownerId ? 'Owner' : `Make ${u.displayName || u.email} owner`}
                </option>
              ))}
            </select>
          ) : (
            <span className="badge badge-neutral">Owner</span>
          )}
        </li>
        {sharedWith.map((id) => {
          const u = byId.get(id);
          return (
            <li key={id} className="flex items-center gap-2.5 text-sm">
              <Avatar name={u?.displayName} email={u?.email} src={u?.photoURL} size="sm" />
              <span className="min-w-0 flex-1 truncate text-fg">{label(id)}</span>
              {manage && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void save({ ownerId: contact.ownerId, sharedWith: sharedWith.filter((s) => s !== id) })}
                  aria-label={`Stop sharing with ${label(id)}`}
                  className="btn btn-ghost btn-icon btn-sm"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-fg-subtle">Admins can see every contact.</p>

      {manage &&
        (adding ? (
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (pick) void save({ ownerId: contact.ownerId, sharedWith: [...sharedWith, pick] });
            }}
          >
            <select aria-label="Teammate to share with" className="input h-8 flex-1 py-0 text-sm" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Choose a teammate…</option>
              {candidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName || u.email}
                </option>
              ))}
            </select>
            <button type="submit" className="btn btn-primary btn-sm" disabled={!pick || busy}>
              Share
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <button type="button" onClick={() => setAdding(true)} disabled={!candidates.length} className="btn btn-secondary btn-sm mt-2">
            <UserPlus className="h-4 w-4" />
            Share with a teammate
          </button>
        ))}
    </section>
  );
}
