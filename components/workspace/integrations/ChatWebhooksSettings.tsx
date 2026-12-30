'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, MessageSquare, Plus, Send, Trash2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { googleApi } from '@/lib/workspace/client/googleApi';
import { relativeTime } from '@/lib/workspace/client/format';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import type { ChatWebhook } from '@/lib/workspace/shared/types';

interface Props {
  /** Show / add only webhooks for this database (e.g. from database settings). */
  databaseId?: string;
  /** Show / add only webhooks for this teamspace. */
  teamspaceId?: string;
}

/**
 * Google Chat incoming webhooks per teamspace or database (used by automations and for
 * notification mirroring). The URL is write-only: it's stored server-side and never shown again.
 */
export function ChatWebhooksSettings({ databaseId, teamspaceId }: Props) {
  const { teamspaces, member } = useWorkspaceStore();
  const isAdmin = member?.role === 'owner' || member?.role === 'admin';
  const [hooks, setHooks] = useState<ChatWebhook[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [scope, setScope] = useState<string>(databaseId ? `db:${databaseId}` : teamspaceId ? `ts:${teamspaceId}` : isAdmin ? 'workspace' : '');

  const load = useCallback(async () => {
    try {
      setHooks((await googleApi.chatWebhooks()).webhooks);
    } catch (err) {
      toast.error(err);
      setHooks([]);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const shown = useMemo(
    () => (hooks || []).filter((h) => (databaseId ? h.databaseId === databaseId : teamspaceId ? h.teamspaceId === teamspaceId : true)),
    [hooks, databaseId, teamspaceId]
  );
  const scopeLabel = (h: ChatWebhook) =>
    h.databaseId ? 'Database' : h.teamspaceId ? teamspaces.find((t) => t.id === h.teamspaceId)?.name || 'Teamspace' : 'Whole workspace';

  const create = async () => {
    setBusy('create');
    try {
      const [kind, id] = scope.split(':');
      await googleApi.createChatWebhook({
        name: name.trim(),
        url: url.trim(),
        teamspaceId: kind === 'ts' ? id : null,
        databaseId: kind === 'db' ? id : null,
      });
      toast.success('Google Chat webhook added.');
      setOpen(false);
      setName('');
      setUrl('');
      await load();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  const test = async (h: ChatWebhook) => {
    setBusy(h.id);
    try {
      await googleApi.testChatWebhook(h.id);
      toast.success(`Test message sent to “${h.name}”.`);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (h: ChatWebhook) => {
    if (!window.confirm(`Remove “${h.name}”? Automations that post to it will start failing.`)) return;
    setBusy(h.id);
    try {
      await googleApi.deleteChatWebhook(h.id);
      setHooks((list) => (list || []).filter((x) => x.id !== h.id));
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  const scopeFixed = !!databaseId || !!teamspaceId;
  const myTeamspaces = teamspaces.filter((t) => !t.archivedAt && (isAdmin || t.memberIds.includes(member?.uid || '') || (t.ownerIds || []).includes(member?.uid || '')));

  return (
    <section className="card mt-4 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
          <MessageSquare className="h-4 w-4 text-fg-muted" /> Google Chat webhooks
        </h2>
        <button type="button" className="btn btn-secondary btn-sm ml-auto" onClick={() => setOpen(true)} disabled={member?.role === 'guest'}>
          <Plus className="h-3.5 w-3.5" /> Add webhook
        </button>
      </div>
      <p className="hint mt-1">Post automation messages and notifications to a Chat space. In Google Chat: space name → Apps & integrations → Webhooks → Add.</p>
      {hooks === null ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-fg-subtle">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line">
          {shown.map((h) => (
            <li key={h.id} className="flex items-center gap-3 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate text-fg">{h.name}</p>
                <p className="text-[12px] text-fg-subtle">
                  {scopeLabel(h)} · added {relativeTime(h.createdAt)}
                </p>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void test(h)} title="Send a test message">
                {busy === h.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void remove(h)} aria-label={`Remove ${h.name}`}>
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
          {!shown.length && <li className="py-4 text-center text-sm text-fg-subtle">No webhooks yet.</li>}
        </ul>
      )}

      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Add a Google Chat webhook"
        description="The URL is stored on the server and never shown again."
        locked={busy === 'create'}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={!name.trim() || !url.trim() || !scope || busy === 'create'} onClick={() => void create()}>
              {busy === 'create' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Add webhook'}
            </button>
          </>
        }
      >
        <label className="label" htmlFor="chat-name">Name</label>
        <input id="chat-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. #sales-wins" maxLength={100} />
        <label className="label mt-3" htmlFor="chat-url">Webhook URL</label>
        <input id="chat-url" className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://chat.googleapis.com/v1/spaces/…" autoComplete="off" spellCheck={false} />
        {!scopeFixed && (
          <>
            <label className="label mt-3" htmlFor="chat-scope">Available to</label>
            <select id="chat-scope" className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
              {!scope && <option value="">Choose a teamspace…</option>}
              {isAdmin && <option value="workspace">Whole workspace</option>}
              {myTeamspaces.map((t) => (
                <option key={t.id} value={`ts:${t.id}`}>
                  {t.icon} {t.name}
                </option>
              ))}
            </select>
          </>
        )}
      </Modal>
    </section>
  );
}
