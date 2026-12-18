import 'server-only';
import { FieldValue } from 'firebase-admin/firestore';
import { coreEnvFromProcess, notify, recordActivity } from '@/lib/workspace/core/records';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import { canComment, canEdit } from '@/lib/workspace/shared/permissions';
import type { CommentActionInput } from '@/lib/workspace/shared/schemas';
import type { CommentThread, Page, WsComment } from '@/lib/workspace/shared/types';
import { HttpError, nowIso, type WsContext } from './context';
import { loadPage } from './pages';

/**
 * Comments (notionprd.md §7): page discussions, inline comments (anchored by a BlockNote
 * comment mark in the Yjs document, so they follow the text as it's edited) and comments on
 * database properties. All writes go through here so notifications are reliable; clients
 * read threads/comments directly (firestore.rules: readable with the page).
 */

const threadsCol = (ctx: WsContext) => ctx.db.collection(COLLECTIONS.threads);
const commentsCol = (ctx: WsContext) => ctx.db.collection(COLLECTIONS.comments);

async function loadThread(ctx: WsContext, threadId: string): Promise<CommentThread> {
  const t = (await threadsCol(ctx).doc(threadId).get()).data() as CommentThread | undefined;
  if (!t || t.workspaceId !== ctx.workspaceId || t.deletedAt) throw new HttpError(404, 'This comment thread no longer exists.', 'not_found');
  return t;
}

async function pageForComment(ctx: WsContext, pageId: string): Promise<Page> {
  const page = await loadPage(ctx, pageId);
  if (!canComment(page, ctx.principals)) throw new HttpError(403, 'You can’t comment on this page.', 'forbidden');
  if (page.deletedAt) throw new HttpError(409, 'This page is in the trash.', 'trashed');
  return page;
}

function makeComment(ctx: WsContext, page: Page, threadId: string, c: { body?: unknown; text: string; mentions?: string[] }): WsComment {
  const now = nowIso();
  return {
    id: newId(),
    workspaceId: ctx.workspaceId,
    pageId: page.id,
    threadId,
    authorId: ctx.uid,
    // Firestore can't store `undefined`; the body is plain JSON from the comment editor.
    body: JSON.parse(JSON.stringify(c.body ?? [])),
    text: c.text.slice(0, 10_000),
    mentions: [...new Set(c.mentions || [])],
    reactions: {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

async function notifyForComment(ctx: WsContext, page: Page, thread: CommentThread, comment: WsComment, isNewThread: boolean) {
  const env = coreEnvFromProcess(ctx.db);
  const payload = { text: comment.text.slice(0, 200), threadId: thread.id, commentId: comment.id };
  const mentioned = comment.mentions.filter((u) => u !== ctx.uid);
  await notify(env, { workspaceId: ctx.workspaceId, recipientIds: mentioned, type: 'mention', actorId: ctx.uid, page, payload });
  // Everyone else in the conversation (or the page's creator for a new thread) gets a comment/reply.
  const others = (isNewThread ? [page.createdBy] : thread.participantIds).filter((u) => u !== ctx.uid && !mentioned.includes(u));
  await notify(env, { workspaceId: ctx.workspaceId, recipientIds: others, type: isNewThread ? 'comment' : 'reply', actorId: ctx.uid, page, payload });
}

export async function commentAction(ctx: WsContext, input: CommentActionInput): Promise<{ thread?: CommentThread; comment?: WsComment; ok?: true }> {
  switch (input.action) {
    case 'createThread': {
      const page = await pageForComment(ctx, input.pageId);
      const threadId = input.threadId || newId();
      if ((await threadsCol(ctx).doc(threadId).get()).exists) throw new HttpError(409, 'That thread already exists.', 'conflict');
      const comment = makeComment(ctx, page, threadId, input.comment);
      const now = comment.createdAt;
      const thread: CommentThread = {
        id: threadId,
        workspaceId: ctx.workspaceId,
        pageId: page.id,
        kind: input.kind,
        propertyId: input.propertyId ?? null,
        quote: input.quote ?? null,
        resolved: false,
        resolvedAt: null,
        resolvedBy: null,
        commentCount: 1,
        participantIds: [ctx.uid],
        createdAt: now,
        createdBy: ctx.uid,
        updatedAt: now,
        deletedAt: null,
      };
      const batch = ctx.db.batch();
      batch.set(threadsCol(ctx).doc(threadId), thread);
      batch.set(commentsCol(ctx).doc(comment.id), comment);
      await batch.commit();
      await Promise.all([
        notifyForComment(ctx, page, thread, comment, true),
        recordActivity(ctx.db, { workspaceId: ctx.workspaceId, pageId: page.id, actorId: ctx.uid, kind: 'commented', diff: { threadId, text: comment.text.slice(0, 120) } }),
      ]);
      return { thread, comment };
    }

    case 'addComment': {
      const thread = await loadThread(ctx, input.threadId);
      const page = await pageForComment(ctx, thread.pageId);
      const comment = makeComment(ctx, page, thread.id, input.comment);
      const batch = ctx.db.batch();
      batch.set(commentsCol(ctx).doc(comment.id), comment);
      batch.update(threadsCol(ctx).doc(thread.id), {
        commentCount: FieldValue.increment(1),
        participantIds: FieldValue.arrayUnion(ctx.uid),
        updatedAt: comment.createdAt,
        // Replying reopens a resolved thread.
        resolved: false,
        resolvedAt: null,
        resolvedBy: null,
      });
      await batch.commit();
      await Promise.all([
        notifyForComment(ctx, page, thread, comment, false),
        recordActivity(ctx.db, { workspaceId: ctx.workspaceId, pageId: page.id, actorId: ctx.uid, kind: 'commented', diff: { threadId: thread.id, text: comment.text.slice(0, 120) } }),
      ]);
      return { comment };
    }

    case 'updateComment': {
      const thread = await loadThread(ctx, input.threadId);
      const page = await pageForComment(ctx, thread.pageId);
      const ref = commentsCol(ctx).doc(input.commentId);
      const existing = (await ref.get()).data() as WsComment | undefined;
      if (!existing || existing.threadId !== thread.id || existing.deletedAt) throw new HttpError(404, 'Comment not found.', 'not_found');
      if (existing.authorId !== ctx.uid) throw new HttpError(403, 'You can only edit your own comments.', 'forbidden');
      const newMentions = (input.comment.mentions || []).filter((u) => !existing.mentions.includes(u) && u !== ctx.uid);
      const updated = { body: JSON.parse(JSON.stringify(input.comment.body ?? [])), text: input.comment.text.slice(0, 10_000), mentions: [...new Set(input.comment.mentions || [])], updatedAt: nowIso() };
      await ref.update(updated);
      if (newMentions.length) {
        await notify(coreEnvFromProcess(ctx.db), {
          workspaceId: ctx.workspaceId,
          recipientIds: newMentions,
          type: 'mention',
          actorId: ctx.uid,
          page,
          payload: { text: updated.text.slice(0, 200), threadId: thread.id, commentId: existing.id },
        });
      }
      return { ok: true };
    }

    case 'deleteComment': {
      const thread = await loadThread(ctx, input.threadId);
      const page = await loadPage(ctx, thread.pageId);
      const ref = commentsCol(ctx).doc(input.commentId);
      const existing = (await ref.get()).data() as WsComment | undefined;
      if (!existing || existing.threadId !== thread.id) throw new HttpError(404, 'Comment not found.', 'not_found');
      if (existing.authorId !== ctx.uid && !canEdit(page, ctx.principals)) throw new HttpError(403, 'You can only delete your own comments.', 'forbidden');
      const now = nowIso();
      await ref.update({ deletedAt: now, body: null, text: '', reactions: {}, updatedAt: now });
      await threadsCol(ctx).doc(thread.id).update({ commentCount: FieldValue.increment(-1), updatedAt: now });
      return { ok: true };
    }

    case 'deleteThread': {
      const thread = await loadThread(ctx, input.threadId);
      const page = await loadPage(ctx, thread.pageId);
      if (thread.createdBy !== ctx.uid && !canEdit(page, ctx.principals)) throw new HttpError(403, 'Only editors or the person who started it can delete a thread.', 'forbidden');
      await threadsCol(ctx).doc(thread.id).update({ deletedAt: nowIso() });
      return { ok: true };
    }

    case 'resolve': {
      const thread = await loadThread(ctx, input.threadId);
      await pageForComment(ctx, thread.pageId);
      const now = nowIso();
      await threadsCol(ctx).doc(thread.id).update(
        input.resolved ? { resolved: true, resolvedAt: now, resolvedBy: ctx.uid, updatedAt: now } : { resolved: false, resolvedAt: null, resolvedBy: null, updatedAt: now }
      );
      return { ok: true };
    }

    case 'react': {
      const thread = await loadThread(ctx, input.threadId);
      await pageForComment(ctx, thread.pageId);
      const ref = commentsCol(ctx).doc(input.commentId);
      await ctx.db.runTransaction(async (tx) => {
        const c = (await tx.get(ref)).data() as WsComment | undefined;
        if (!c || c.threadId !== thread.id || c.deletedAt) throw new HttpError(404, 'Comment not found.', 'not_found');
        const reactions = { ...(c.reactions || {}) };
        const users = new Set(reactions[input.emoji] || []);
        if (input.on) users.add(ctx.uid);
        else users.delete(ctx.uid);
        if (users.size) reactions[input.emoji] = [...users];
        else delete reactions[input.emoji];
        if (Object.keys(reactions).length > 30) throw new HttpError(400, 'Too many different reactions on this comment.', 'bad_request');
        tx.update(ref, { reactions });
      });
      return { ok: true };
    }
  }
}
