'use client';

import { DefaultThreadStoreAuth, ThreadStore, type CommentData, type ThreadData } from '@blocknote/core/comments';
import { collection, onSnapshot, query, where, type Unsubscribe } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import type { CommentThread, WorkspaceMember, WsComment } from '@/lib/workspace/shared/types';
import { wsApi } from './api';
import { useWorkspaceStore } from './store';
import { toast } from './toast';

/** Plain text of a BlockNote comment body (array of blocks). */
export function bodyText(body: unknown): string {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== 'object') return;
    const n = node as { type?: string; text?: string; content?: unknown; children?: unknown; props?: { label?: string } };
    if (n.type === 'text' && typeof n.text === 'string') out.push(n.text);
    if (n.type === 'mention' && n.props?.label) out.push(`@${n.props.label}`);
    walk(n.content);
    if (n.children) {
      out.push('\n');
      walk(n.children);
    }
  };
  walk(body);
  return out.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/** uids whose "@Display Name" appears in the text. */
export function mentionsIn(text: string, members: WorkspaceMember[]): string[] {
  const lower = text.toLowerCase();
  return members.filter((m) => m.displayName && lower.includes(`@${m.displayName.toLowerCase()}`)).map((m) => m.uid);
}

const toDate = (iso: string | null | undefined) => (iso ? new Date(iso) : new Date(0));

function toCommentData(c: WsComment): CommentData {
  const reactions = Object.entries(c.reactions || {}).map(([emoji, userIds]) => ({ emoji, userIds, createdAt: toDate(c.createdAt) }));
  const base = { type: 'comment' as const, id: c.id, userId: c.authorId, createdAt: toDate(c.createdAt), updatedAt: toDate(c.updatedAt), reactions, metadata: {} };
  return c.deletedAt ? { ...base, deletedAt: toDate(c.deletedAt), body: undefined } : { ...base, body: c.body };
}

/**
 * BlockNote ThreadStore backed by ws_comment_threads / ws_comments. Reads are live
 * Firestore listeners (rules: readable with the page); writes go through
 * /api/ws/comments so notifications and permission checks happen on the server.
 * Only inline threads (anchored by a comment mark in the document) live here; page-level
 * discussions and property comments use the same collections through CommentsPanel.
 */
export class FirestoreThreadStore extends ThreadStore {
  private threads = new Map<string, ThreadData>();
  private rawThreads = new Map<string, CommentThread>();
  private rawComments = new Map<string, WsComment>();
  private subscribers = new Set<(t: Map<string, ThreadData>) => void>();
  private unsubs: Unsubscribe[] = [];

  constructor(
    private readonly pageId: string,
    uid: string,
    role: 'comment' | 'editor'
  ) {
    super(new DefaultThreadStoreAuth(uid, role));
    this.unsubs.push(
      onSnapshot(
        query(collection(db, COLLECTIONS.threads), where('pageId', '==', pageId)),
        (snap) => {
          this.rawThreads.clear();
          snap.forEach((d) => {
            const t = d.data() as CommentThread;
            if (t.kind === 'inline' && !t.deletedAt) this.rawThreads.set(t.id, t);
          });
          this.rebuild();
        },
        () => undefined
      ),
      onSnapshot(
        query(collection(db, COLLECTIONS.comments), where('pageId', '==', pageId)),
        (snap) => {
          this.rawComments.clear();
          snap.forEach((d) => this.rawComments.set(d.id, d.data() as WsComment));
          this.rebuild();
        },
        () => undefined
      )
    );
  }

  destroy() {
    this.unsubs.forEach((u) => u());
    this.subscribers.clear();
  }

  private rebuild() {
    const byThread = new Map<string, WsComment[]>();
    for (const c of this.rawComments.values()) byThread.set(c.threadId, [...(byThread.get(c.threadId) || []), c]);
    const next = new Map<string, ThreadData>();
    for (const t of this.rawThreads.values()) {
      const comments = (byThread.get(t.id) || []).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(toCommentData);
      if (!comments.length) continue;
      next.set(t.id, {
        type: 'thread',
        id: t.id,
        createdAt: toDate(t.createdAt),
        updatedAt: toDate(t.updatedAt),
        comments,
        resolved: t.resolved,
        resolvedUpdatedAt: t.resolvedAt ? toDate(t.resolvedAt) : undefined,
        resolvedBy: t.resolvedBy || undefined,
        metadata: { quote: t.quote },
      });
    }
    // Keep optimistic threads that the listener hasn't delivered yet.
    for (const [id, t] of this.threads) if (!next.has(id) && t.metadata?.optimistic) next.set(id, t);
    this.threads = next;
    this.subscribers.forEach((fn) => fn(this.threads));
  }

  private payload(body: unknown) {
    const text = bodyText(body);
    return { body, text, mentions: mentionsIn(text, useWorkspaceStore.getState().members) };
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      toast.error(err, 'Could not save the comment.');
      throw err;
    }
  }

  addThreadToDocument = undefined;

  async createThread(options: { initialComment: { body: unknown; metadata?: unknown }; metadata?: { quote?: string } }): Promise<ThreadData> {
    const threadId = newId();
    const res = await this.call(() =>
      wsApi.comment({ action: 'createThread', pageId: this.pageId, threadId, kind: 'inline', quote: options.metadata?.quote?.slice(0, 500), comment: this.payload(options.initialComment.body) })
    );
    const now = new Date();
    const thread: ThreadData = {
      type: 'thread',
      id: threadId,
      createdAt: now,
      updatedAt: now,
      comments: res.comment ? [toCommentData(res.comment)] : [],
      resolved: false,
      metadata: { optimistic: true },
    };
    this.threads.set(threadId, thread);
    this.subscribers.forEach((fn) => fn(this.threads));
    return thread;
  }

  async addComment(options: { comment: { body: unknown }; threadId: string }): Promise<CommentData> {
    const res = await this.call(() => wsApi.comment({ action: 'addComment', threadId: options.threadId, comment: this.payload(options.comment.body) }));
    return toCommentData(res.comment!);
  }

  async updateComment(options: { comment: { body: unknown }; threadId: string; commentId: string }): Promise<void> {
    await this.call(() => wsApi.comment({ action: 'updateComment', threadId: options.threadId, commentId: options.commentId, comment: this.payload(options.comment.body) }));
  }

  async deleteComment(options: { threadId: string; commentId: string }): Promise<void> {
    await this.call(() => wsApi.comment({ action: 'deleteComment', threadId: options.threadId, commentId: options.commentId }));
  }

  async deleteThread(options: { threadId: string }): Promise<void> {
    await this.call(() => wsApi.comment({ action: 'deleteThread', threadId: options.threadId }));
  }

  async resolveThread(options: { threadId: string }): Promise<void> {
    await this.call(() => wsApi.comment({ action: 'resolve', threadId: options.threadId, resolved: true }));
  }

  async unresolveThread(options: { threadId: string }): Promise<void> {
    await this.call(() => wsApi.comment({ action: 'resolve', threadId: options.threadId, resolved: false }));
  }

  async addReaction(options: { threadId: string; commentId: string; emoji: string }): Promise<void> {
    await this.call(() => wsApi.comment({ action: 'react', threadId: options.threadId, commentId: options.commentId, emoji: options.emoji, on: true }));
  }

  async deleteReaction(options: { threadId: string; commentId: string; emoji: string }): Promise<void> {
    await this.call(() => wsApi.comment({ action: 'react', threadId: options.threadId, commentId: options.commentId, emoji: options.emoji, on: false }));
  }

  getThread(threadId: string): ThreadData {
    const t = this.threads.get(threadId);
    if (!t) throw new Error('Thread not found');
    return t;
  }

  getThreads(): Map<string, ThreadData> {
    return this.threads;
  }

  subscribe(cb: (threads: Map<string, ThreadData>) => void): () => void {
    this.subscribers.add(cb);
    return () => this.subscribers.delete(cb);
  }
}
