'use client';

import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { Awareness } from 'y-protocols/awareness';
import { ApiError, wsApi } from './api';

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
 * The Phase 2 Hocuspocus provider replaces `push`/`refresh` with a WebSocket while the
 * document, fragment name and IndexedDB cache stay the same.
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
    if (!this.canWrite || this.destroyed) return;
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
    if (this.destroyed || this.inFlight) return;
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
    if (this.canWrite && this.pendingUpdate().byteLength > 2) await this.push().catch(() => undefined);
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
