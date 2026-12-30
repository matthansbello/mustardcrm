/**
 * Mustard Workspace collab server (notionprd.md §5): Hocuspocus over WebSocket.
 *
 * - One Yjs document per page; the document name is the page id.
 * - onAuthenticate verifies the Firebase ID token, loads the page and the caller's
 *   membership, rejects anyone who can't view and makes the connection read-only for
 *   viewers/commenters and for locked, archived or trashed pages.
 * - Load/store use the same Storage snapshot as the HTTP content route
 *   (lib/workspace/core/snapshot), merging under a generation precondition, so HTTP saves
 *   and socket edits never overwrite each other.
 * - After each store: derived metadata, versions every 10 minutes, Updates feed and
 *   mention notifications (lib/workspace/core/afterSave).
 * - Each loaded document watches its page: when access is revoked the affected sockets
 *   are closed at once, and edit rights are re-evaluated live.
 */
import { Server, type Connection, type Document } from '@hocuspocus/server';
import { applicationDefault, cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import * as Y from 'yjs';
import { afterContentSaved } from '../../lib/workspace/core/afterSave';
import { coreEnvFromProcess } from '../../lib/workspace/core/records';
import { mergeIntoSnapshot, readSnapshot } from '../../lib/workspace/core/snapshot';
import { COLLECTIONS, MAX_CONTENT_UPDATE_BYTES } from '../../lib/workspace/shared/config';
import { canEdit, canView, principalsFor } from '../../lib/workspace/shared/permissions';
import type { Page, Principal, WorkspaceMember } from '../../lib/workspace/shared/types';

interface Ctx {
  uid: string;
  workspaceId: string;
  principals: Principal[];
  /** When the Firebase ID token used to connect expires (ms since epoch). */
  expiresAt: number;
}

// ---------------------------------------------------------------------------
// Firebase Admin
// ---------------------------------------------------------------------------

function credential() {
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    const parsed = JSON.parse(json) as { project_id: string; client_email: string; private_key: string };
    return cert({ projectId: parsed.project_id, clientEmail: parsed.client_email, privateKey: parsed.private_key.replace(/\\n/g, '\n') } as ServiceAccount);
  }
  if (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
    return cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    } as ServiceAccount);
  }
  // Cloud Run: the service account attached to the service.
  return applicationDefault();
}

const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
const storageBucket = process.env.FIREBASE_STORAGE_BUCKET || process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
if (!getApps().length) initializeApp({ credential: credential(), projectId, storageBucket });

const db = getFirestore();
const bucket = getStorage().bucket();
const env = coreEnvFromProcess(db);

const log = (level: 'info' | 'warn' | 'error', message: string, extra: Record<string, unknown> = {}) =>
  console[level === 'info' ? 'log' : level](JSON.stringify({ severity: level.toUpperCase(), message, ...extra }));

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

const PAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;

async function loadPage(pageId: string): Promise<Page | null> {
  const snap = await db.collection(COLLECTIONS.pages).doc(pageId).get();
  return snap.exists ? ({ ...(snap.data() as Page), id: snap.id } as Page) : null;
}

const writable = (page: Page, principals: Principal[]) =>
  canEdit(page, principals) && !page.deletedAt && !page.archivedAt && !page.locked;

/** Page watchers for loaded documents: revoke sockets as soon as access changes. */
const watchers = new Map<string, () => void>();

function applyAccess(document: Document, page: Page | null) {
  for (const connection of document.getConnections() as Connection<Ctx>[]) {
    const ctx = connection.context;
    if (!page || !canView(page, ctx.principals)) {
      log('info', 'revoking collab access', { pageId: document.name, uid: ctx.uid });
      connection.close({ code: 4403, reason: 'Access revoked' });
      continue;
    }
    connection.readOnly = !writable(page, ctx.principals);
  }
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = new Server<Ctx>({
  name: 'mustard-workspace-collab',
  port: Number(process.env.PORT || 1234),
  timeout: 30_000,
  debounce: 2_000,
  maxDebounce: 10_000,
  quiet: true,
  // Bound what one socket (even before it authenticates) can make the server buffer.
  websocketOptions: { maxPayload: MAX_CONTENT_UPDATE_BYTES },

  async onRequest({ request, response }) {
    if (request.url === '/health' || request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok: true, documents: server.hocuspocus.getDocumentsCount(), connections: server.hocuspocus.getConnectionsCount() }));
      // Stop Hocuspocus from handling the request further.
      throw null;
    }
  },

  async onAuthenticate({ token, documentName, connectionConfig }) {
    if (!PAGE_ID.test(documentName)) throw new Error('Bad document name');
    let uid: string;
    let expiresAt: number;
    try {
      const decoded = await getAuth().verifyIdToken(token, true);
      uid = decoded.uid;
      expiresAt = decoded.exp * 1000;
    } catch {
      throw new Error('Unauthenticated');
    }
    const page = await loadPage(documentName);
    if (!page) throw new Error('Not found');
    const memberSnap = await db.collection(COLLECTIONS.members).doc(`${page.workspaceId}_${uid}`).get();
    const member = memberSnap.data() as (WorkspaceMember & { principals?: Principal[] }) | undefined;
    if (!member || member.status !== 'active') throw new Error('Not a member');
    const principals = member.principals || principalsFor(uid, page.workspaceId, member.role, member.teamspaceIds || []);
    if (!canView(page, principals)) throw new Error('Forbidden');
    connectionConfig.readOnly = !writable(page, principals);
    return { uid, workspaceId: page.workspaceId, principals, expiresAt } satisfies Ctx;
  },

  async onLoadDocument({ documentName, document }) {
    const { state } = await readSnapshot(bucket, documentName);
    if (state.byteLength) Y.applyUpdate(document, state);
    return document;
  },

  async afterLoadDocument({ documentName, document }) {
    if (watchers.has(documentName)) return;
    const unsubscribe = db
      .collection(COLLECTIONS.pages)
      .doc(documentName)
      .onSnapshot(
        (snap) => applyAccess(document, snap.exists ? ({ ...(snap.data() as Page), id: snap.id } as Page) : null),
        (err) => log('error', 'page watcher failed', { pageId: documentName, error: String(err) })
      );
    watchers.set(documentName, unsubscribe);
  },

  async afterUnloadDocument({ documentName }) {
    watchers.get(documentName)?.();
    watchers.delete(documentName);
  },

  async onStoreDocument({ documentName, document, lastContext }) {
    const update = Y.encodeStateAsUpdate(document);
    const { doc, state, changed } = await mergeIntoSnapshot(bucket, documentName, update);
    // Edits saved over HTTP while the socket was open: bring them into the live document.
    Y.applyUpdate(document, state);
    if (!changed) return;
    const page = await loadPage(documentName);
    const uid = lastContext?.uid;
    if (!page || !uid) return;
    await afterContentSaved(env, bucket, { page, uid, doc, state });
  },
});

// ---------------------------------------------------------------------------
// Membership sweep
// ---------------------------------------------------------------------------

/**
 * Page watchers catch sharing changes on the page itself. Membership changes (suspended,
 * removed from a teamspace, CRM deactivation) live on the member doc, so once a minute every
 * open connection's member doc is re-read: principals are refreshed and access re-applied.
 * Connections whose ID token has expired are closed; the client reconnects with a fresh
 * token, which onAuthenticate verifies (and checks for revocation) again.
 */
const SWEEP_MS = 60_000;

async function sweep() {
  const members = new Map<string, (WorkspaceMember & { principals?: Principal[] }) | null>();
  for (const [name, document] of server.hocuspocus.documents) {
    const connections = document.getConnections() as Connection<Ctx>[];
    if (!connections.length) continue;
    for (const connection of connections) {
      const ctx = connection.context;
      if (Date.now() >= ctx.expiresAt) {
        connection.close({ code: 4401, reason: 'Session expired' });
        continue;
      }
      const key = `${ctx.workspaceId}_${ctx.uid}`;
      if (!members.has(key)) {
        const snap = await db.collection(COLLECTIONS.members).doc(key).get();
        members.set(key, snap.exists ? (snap.data() as WorkspaceMember & { principals?: Principal[] }) : null);
      }
      const member = members.get(key);
      if (!member || member.status !== 'active') {
        log('info', 'closing collab connection: membership ended', { pageId: name, uid: ctx.uid });
        connection.close({ code: 4403, reason: 'Access revoked' });
        continue;
      }
      ctx.principals = member.principals || principalsFor(ctx.uid, ctx.workspaceId, member.role, member.teamspaceIds || []);
    }
    applyAccess(document, await loadPage(name));
  }
}

setInterval(() => {
  sweep().catch((err) => log('error', 'membership sweep failed', { error: String(err) }));
}, SWEEP_MS).unref();

server
  .listen()
  .then(() => log('info', 'collab server listening', { port: server.address.port }))
  .catch((err: unknown) => {
    log('error', 'collab server failed to start', { error: String(err) });
    process.exit(1);
  });
