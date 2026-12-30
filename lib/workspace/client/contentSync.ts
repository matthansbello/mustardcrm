'use client';

import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { IndexeddbPersistence } from 'y-indexeddb';
import { Awareness } from 'y-protocols/awareness';
import { auth } from '@/lib/firebase/client';
import { ApiError, wsApi } from './api';

/** WebSocket URL of the Hocuspocus collab server (Phase 2). Empty → HTTP saves (ADR-005). */
export const COLLAB_URL = process.env.NEXT_PUBLIC_COLLAB_URL || '';
export const LIVE_COLLAB = !!COLLAB_URL;

export type SyncStatus = 'loading' | 'saved' | 'saving' | 'unsaved' | 'offline' | 'error' | 'readonly';

const DEBOUNCE_MS = 1500;
const MAX_WAIT_MS = 8000;
const SERVER_ORIGIN = Symbol('server');

/**
 * Keeps one page's Yjs document in sync (ADR-005):
 *  - IndexedDB (y-indexeddb) so edits survive reloads and offline periods;
 *  - the server, by sending updates since the last known server state and applying the
 *    merged state it returns (picks up other people's edits too);
 *  - `refresh()` pulls the latest state when someone else saved (the page view calls it
 *    when the page's lastEditedAt changes).
 *
 * With NEXT_PUBLIC_COLLAB_URL set (Phase 2), a Hocuspocus provider replaces `push`/`refresh`:
 * edits stream over a WebSocket, awareness carries live cursors, and the server closes the
 * socket (code 4403) when access is revoked. The document, fragment name and IndexedDB
 * cache are the same in both modes.
 */
export class PageContentSync {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  status: SyncStatus = 'loading';
  error: string | null = null;

  private local: IndexeddbPersistence | null = null;
  private serverVector: Uint8Array | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private firstPendingAt = 0;
  private inFlight: Promise<void> | null = null;
  private listeners = new Set<(s: SyncStatus) => void>();
  private destroyed = false;
  private provider: HocuspocusProvider | null = null;
  private readOnlyScope = false;
  /** True when edits stream through the collab server. */
  readonly live = LIVE_COLLAB;

  constructor(
    private pageId: string,
    private readonly canWrite: boolean
  ) {}

  onStatus(fn: (s: SyncStatus) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private setStatus(status: SyncStatus, error: string | null = null) {
    this.status = status;
    this.error = error;
    this.listeners.forEach((fn) => fn(status));
  }

  /** Load from IndexedDB and the server. Resolves when the doc is ready to bind to an editor. */
  async load(): Promise<void> {
    try {
      this.local = new IndexeddbPersistence(`mustard-ws:${this.pageId}`, this.doc);
      await Promise.race([this.local.whenSynced, new Promise((r) => setTimeout(r, 1500))]);
    } catch {
      // IndexedDB unavailable (private mode): carry on with the server only.
    }

    if (this.live) {
      await this.connectLive();
      return;
    }

    try {
      const state = await wsApi.getContent(this.pageId);
      if (state.byteLength) Y.applyUpdate(this.doc, state, SERVER_ORIGIN);
      this.serverVector = state.byteLength ? Y.encodeStateVectorFromUpdate(state) : new Uint8Array([0]);
      this.setStatus(this.canWrite ? 'saved' : 'readonly');
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) throw err;
      // Offline: work from the local copy and sync when back online.
      this.setStatus('offline');
    }

    this.doc.on('update', this.handleUpdate);
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('beforeunload', this.flushOnUnload);

    // Edits made offline in an earlier session are in IndexedDB but not on the server yet.
    if (this.canWrite && this.pendingUpdate().byteLength > 2) this.schedule();
  }

  /** Connect to the collab server; resolves after the first sync (or a short timeout when offline). */
  private connectLive(): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      setTimeout(() => {
        if (!settled) this.updateLiveStatus();
        done();
      }, 4000);
      this.provider = new HocuspocusProvider({
        url: COLLAB_URL,
        name: this.pageId,
        document: this.doc,
        awareness: this.awareness,
        token: async () => (await auth.currentUser?.getIdToken()) || '',
        onAuthenticated: ({ scope }) => {
          this.readOnlyScope = scope === 'readonly';
          this.updateLiveStatus();
        },
        onAuthenticationFailed: ({ reason }) => {
          this.setStatus('error', /forbidden|not a member/i.test(reason) ? 'You don’t have access to this page.' : 'Could not connect to live editing.');
          done();
        },
        onSynced: ({ state }) => {
          this.updateLiveStatus();
          if (state) done();
        },
        onStatus: () => this.updateLiveStatus(),
        onUnsyncedChanges: () => this.updateLiveStatus(),
        onClose: ({ event }) => {
          // 4401 (session expired) needs nothing here: the provider reconnects by itself and
          // `token` above fetches a fresh ID token.
          if (event.code === 4403) {
            this.setStatus('error', 'Your access to this page was removed.');
            this.provider?.destroy();
            this.provider = null;
          }
        },
      });
    });
  }

  private updateLiveStatus() {
    const p = this.provider;
    if (!p || this.destroyed || this.status === 'error') return;
    const connected = p.isSynced && p.isAuthenticated;
    if (!connected) this.setStatus('offline');
    else if (!this.canWrite || this.readOnlyScope) this.setStatus('readonly');
    else this.setStatus(p.hasUnsyncedChanges ? 'saving' : 'saved');
  }

  private handleUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin === SERVER_ORIGIN || !this.canWrite || this.destroyed) return;
    this.setStatus(navigator.onLine ? 'unsaved' : 'offline');
    this.schedule();
  };

  private handleOnline = () => {
    if (this.canWrite) void this.push();
    else void this.refresh();
  };

  private flushOnUnload = (e: BeforeUnloadEvent) => {
    if (this.status === 'unsaved' || this.status === 'saving') {
      void this.push();
      // IndexedDB already has the edits; this only warns about unsynced server state.
      e.preventDefault();
    }
  };

  private pendingUpdate(): Uint8Array {
    return this.serverVector ? Y.encodeStateAsUpdate(this.doc, this.serverVector) : Y.encodeStateAsUpdate(this.doc);
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    const now = Date.now();
    if (!this.firstPendingAt) this.firstPendingAt = now;
    const wait = now - this.firstPendingAt >= MAX_WAIT_MS ? 0 : DEBOUNCE_MS;
    this.timer = setTimeout(() => void this.push(), wait);
  }

  /** Send everything the server hasn't seen; apply the merged state it returns. */
  async push(): Promise<void> {
    if (!this.canWrite || this.destroyed || this.live) return;
    if (this.inFlight) {
      await this.inFlight;
      if (this.pendingUpdate().byteLength <= 2) return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.firstPendingAt = 0;

    const update = this.pendingUpdate();
    this.setStatus('saving');
    this.inFlight = (async () => {
      try {
        const merged = await wsApi.putContent(this.pageId, update);
        if (this.destroyed) return;
        Y.applyUpdate(this.doc, merged, SERVER_ORIGIN);
        this.serverVector = Y.encodeStateVectorFromUpdate(merged);
        const stillPending = this.pendingUpdate().byteLength > 2;
        this.setStatus(stillPending ? 'unsaved' : 'saved');
        if (stillPending) this.schedule();
      } catch (err) {
        if (err instanceof ApiError && err.status === 423) {
          this.setStatus('error', 'This page is locked, so your latest changes weren’t saved.');
        } else if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 409) {
          this.setStatus('error', err.message);
        } else {
          this.setStatus('offline');
          // Retry with backoff while the page stays open.
          this.timer = setTimeout(() => void this.push(), 5000);
        }
      } finally {
        this.inFlight = null;
      }
    })();
    await this.inFlight;
  }

  /** Pull the latest server state (someone else saved). Local unsaved edits are kept. */
  async refresh(): Promise<void> {
    if (this.destroyed || this.inFlight || this.live) return;
    try {
      const state = await wsApi.getContent(this.pageId);
      if (this.destroyed || !state.byteLength) return;
      Y.applyUpdate(this.doc, state, SERVER_ORIGIN);
      this.serverVector = Y.encodeStateVectorFromUpdate(state);
    } catch {
      // Next refresh or save will catch up.
    }
  }

  async destroy() {
    if (this.destroyed) return;
    if (!this.live && this.canWrite && this.pendingUpdate().byteLength > 2) await this.push().catch(() => undefined);
    this.provider?.destroy();
    this.provider = null;
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
    this.doc.off('update', this.handleUpdate);
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('beforeunload', this.flushOnUnload);
    this.awareness.destroy();
    await this.local?.destroy().catch(() => undefined);
    this.doc.destroy();
  }
}
