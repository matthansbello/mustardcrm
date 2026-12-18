'use client';

import React, { useMemo, useState } from 'react';
import { Check, CornerDownLeft, MoreHorizontal, RotateCcw, Smile, Trash2 } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { MenuItem, Popover } from '@/components/workspace/ui/Popover';
import { wsApi } from '@/lib/workspace/client/api';
import { relativeTime } from '@/lib/workspace/client/format';
import { selectMemberName, useWorkspaceStore } from '@/lib/workspace/client/store';
import { mentionsIn } from '@/lib/workspace/client/threadStore';
import { toast } from '@/lib/workspace/client/toast';
import type { CommentThread, WsComment } from '@/lib/workspace/shared/types';

const QUICK_REACTIONS = ['👍', '🎉', '❤️', '👀', '✅'];

/** Plain text → the BlockNote block shape stored on comments (so inline and page comments match). */
function textBody(text: string) {
  return text.split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line, styles: {} }] : [] }));
}

function useCommentInput() {
  const members = useWorkspaceStore((s) => s.members);
  return (text: string) => {
    const t = text.trim();
    return { body: textBody(t), text: t, mentions: mentionsIn(t, members) };
  };
}

function Composer({ placeholder, onSubmit, autoFocus }: { placeholder: string; onSubmit: (text: string) => Promise<void>; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await onSubmit(text);
      setText('');
    } catch (err) {
      toast.error(err, 'Could not post the comment.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="relative">
      <textarea
        className="input min-h-[38px] resize-none pr-9 text-sm"
        rows={Math.min(6, Math.max(1, text.split('\n').length))}
        placeholder={placeholder}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <button type="button" aria-label="Post comment" disabled={!text.trim() || busy} onClick={() => void submit()} className="btn btn-ghost btn-icon btn-sm absolute bottom-1 right-1">
        <CornerDownLeft className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function CommentItem({ c, thread, canModerate }: { c: WsComment; thread: CommentThread; canModerate: boolean }) {
  const members = useWorkspaceStore((s) => s.members);
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [emoji, setEmoji] = useState<HTMLElement | null>(null);
  const author = members.find((m) => m.uid === c.authorId);
  const react = (e: string, on: boolean) => void wsApi.comment({ action: 'react', threadId: thread.id, commentId: c.id, emoji: e, on }).catch((err) => toast.error(err));
  if (c.deletedAt) return <p className="py-1 text-[13px] italic text-fg-subtle">Comment deleted</p>;
  return (
    <div className="group flex gap-2.5 py-1.5">
      <Avatar name={author?.displayName} email={author?.email} src={author?.photoURL} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[13px] font-medium text-fg">{selectMemberName(members, c.authorId)}</span>
          <span className="text-[11px] text-fg-subtle" title={new Date(c.createdAt).toLocaleString()}>
            {relativeTime(c.createdAt)}
            {c.updatedAt !== c.createdAt && ' · edited'}
          </span>
          <span className="ml-auto flex opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            <button type="button" aria-label="Add reaction" className="btn btn-ghost btn-icon btn-sm h-6 w-6" onClick={(e) => setEmoji(e.currentTarget)}>
              <Smile className="h-3.5 w-3.5" />
            </button>
            {(c.authorId === uid || canModerate) && (
              <button type="button" aria-label="Comment options" className="btn btn-ghost btn-icon btn-sm h-6 w-6" onClick={(e) => setMenu(e.currentTarget)}>
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            )}
          </span>
        </div>
        <p className="whitespace-pre-wrap break-words text-sm text-fg">{c.text}</p>
        {Object.keys(c.reactions || {}).length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {Object.entries(c.reactions).map(([e, uids]) =>
              uids.length ? (
                <button
                  key={e}
                  type="button"
                  aria-pressed={uids.includes(uid)}
                  title={uids.map((u) => selectMemberName(members, u)).join(', ')}
                  onClick={() => react(e, !uids.includes(uid))}
                  className={`rounded-full border px-1.5 text-[12px] ${uids.includes(uid) ? 'border-accent/50 bg-accent-soft text-fg' : 'border-line text-fg-muted hover:bg-surface-2'}`}
                >
                  {e} {uids.length}
                </button>
              ) : null
            )}
          </div>
        )}
      </div>
      <Popover open={!!emoji} anchor={emoji} onClose={() => setEmoji(null)} align="end" width={190}>
        <div className="flex gap-1 p-1">
          {QUICK_REACTIONS.map((e) => (
            <button
              key={e}
              type="button"
              className="rounded p-1 text-lg hover:bg-surface-2"
              onClick={() => {
                setEmoji(null);
                react(e, !(c.reactions?.[e] || []).includes(uid));
              }}
            >
              {e}
            </button>
          ))}
        </div>
      </Popover>
      <Popover open={!!menu} anchor={menu} onClose={() => setMenu(null)} align="end" width={180}>
        <MenuItem
          icon={Trash2}
          danger
          onClick={() => {
            setMenu(null);
            void wsApi.comment({ action: 'deleteComment', threadId: thread.id, commentId: c.id }).catch((err) => toast.error(err));
          }}
        >
          Delete comment
        </MenuItem>
      </Popover>
    </div>
  );
}

function ThreadCard({ thread, comments, canComment, canModerate, label }: { thread: CommentThread; comments: WsComment[]; canComment: boolean; canModerate: boolean; label?: string }) {
  const toInput = useCommentInput();
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const [replying, setReplying] = useState(false);
  return (
    <div className={`rounded-lg border border-line bg-surface px-3 py-2 ${thread.resolved ? 'opacity-70' : ''}`}>
      <div className="flex items-center gap-2">
        {label && <span className="badge badge-neutral">{label}</span>}
        {thread.quote && <span className="truncate border-l-2 border-amber-400/60 pl-2 text-[12px] text-fg-muted">{thread.quote}</span>}
        <span className="ml-auto flex gap-0.5">
          {canComment && (
            <button
              type="button"
              className="btn btn-ghost btn-sm h-6 px-1.5 text-[12px]"
              onClick={() => void wsApi.comment({ action: 'resolve', threadId: thread.id, resolved: !thread.resolved }).catch((err) => toast.error(err))}
            >
              {thread.resolved ? <RotateCcw className="h-3 w-3" /> : <Check className="h-3 w-3" />}
              {thread.resolved ? 'Reopen' : 'Resolve'}
            </button>
          )}
          {(thread.createdBy === uid || canModerate) && (
            <button
              type="button"
              aria-label="Delete thread"
              className="btn btn-ghost btn-icon btn-sm h-6 w-6"
              onClick={() => window.confirm('Delete this whole discussion?') && void wsApi.comment({ action: 'deleteThread', threadId: thread.id }).catch((err) => toast.error(err))}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </span>
      </div>
      {comments.map((c) => (
        <CommentItem key={c.id} c={c} thread={thread} canModerate={canModerate} />
      ))}
      {canComment &&
        (replying ? (
          <div className="mt-1">
            <Composer placeholder="Reply…" autoFocus onSubmit={async (t) => void (await wsApi.comment({ action: 'addComment', threadId: thread.id, comment: toInput(t) }))} />
          </div>
        ) : (
          <button type="button" className="mt-0.5 text-[12px] text-fg-subtle hover:text-fg" onClick={() => setReplying(true)}>
            Reply
          </button>
        ))}
    </div>
  );
}

/**
 * Page-level discussions (and, on database rows, comments on a property). Inline comments
 * anchored to text are shown by BlockNote's threads sidebar instead.
 */
export function Discussions({
  pageId,
  threads,
  comments,
  canComment,
  canModerate,
  filter,
  propertyNames,
}: {
  pageId: string;
  threads: CommentThread[];
  comments: WsComment[];
  canComment: boolean;
  canModerate: boolean;
  filter: 'open' | 'resolved';
  propertyNames?: Record<string, string>;
}) {
  const toInput = useCommentInput();
  const byThread = useMemo(() => {
    const map = new Map<string, WsComment[]>();
    for (const c of comments) map.set(c.threadId, [...(map.get(c.threadId) || []), c]);
    return map;
  }, [comments]);
  const shown = threads
    .filter((t) => t.kind !== 'inline' && t.resolved === (filter === 'resolved'))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return (
    <div className="space-y-2">
      {canComment && filter === 'open' && (
        <Composer placeholder="Add a comment to the page… (@Name to mention)" onSubmit={async (t) => void (await wsApi.comment({ action: 'createThread', pageId, kind: 'page', comment: toInput(t) }))} />
      )}
      {shown.map((t) => (
        <ThreadCard
          key={t.id}
          thread={t}
          comments={byThread.get(t.id) || []}
          canComment={canComment}
          canModerate={canModerate}
          label={t.kind === 'property' && t.propertyId ? propertyNames?.[t.propertyId] || 'Property' : undefined}
        />
      ))}
    </div>
  );
}

/** Comment on one property of a database row (shown in the row's comment panel with a label). */
export function PropertyCommentComposer({ pageId, propertyId, onDone }: { pageId: string; propertyId: string; onDone: () => void }) {
  const toInput = useCommentInput();
  return (
    <Composer
      autoFocus
      placeholder="Comment on this property…"
      onSubmit={async (t) => {
        await wsApi.comment({ action: 'createThread', pageId, kind: 'property', propertyId, comment: toInput(t) });
        onDone();
      }}
    />
  );
}
