import 'server-only';
import { NextResponse } from 'next/server';
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, DEFAULT_WORKSPACE_ID } from '@/lib/workspace/shared/config';
import { principalsFor } from '@/lib/workspace/shared/permissions';
import type { Principal, WorkspaceMember } from '@/lib/workspace/shared/types';

/** Thrown inside route handlers; `handle()` turns it into a JSON response. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string
  ) {
    super(message);
  }
}

export type Admin = typeof import('@/lib/firebase/admin');

/**
 * Load the Admin SDK lazily (same pattern as /api/auth/sync) so a broken credential
 * setup produces a readable error instead of a module crash.
 */
export async function loadAdmin(): Promise<Admin> {
  try {
    return await import('@/lib/firebase/admin');
  } catch (err) {
    console.error('[ws] Firebase Admin SDK failed to load', err instanceof Error ? err.message : err);
    throw new HttpError(503, 'The server could not start its Firebase connection. Try again shortly.', 'server_startup');
  }
}

export interface WsContext {
  admin: Admin;
  db: Firestore;
  uid: string;
  email: string;
  name: string;
  picture: string | null;
  workspaceId: string;
  /** Null only during bootstrap, before the member doc exists. */
  member: WorkspaceMember | null;
  principals: Principal[];
  requestId: string;
}

export const memberDocId = (workspaceId: string, uid: string) => `${workspaceId}_${uid}`;

/**
 * Verify the Firebase ID token and load the caller's workspace membership.
 * `allowNonMember` is only for /api/ws/bootstrap, which provisions membership.
 */
export async function getWsContext(request: Request, opts: { allowNonMember?: boolean } = {}): Promise<WsContext> {
  const admin = await loadAdmin();
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) throw new HttpError(401, 'Sign in to continue.', 'unauthenticated');

  let decoded: Awaited<ReturnType<Admin['adminAuth']['verifyIdToken']>>;
  try {
    // checkRevoked: a deactivated or signed-out-everywhere user loses access immediately.
    decoded = await admin.adminAuth.verifyIdToken(header.slice(7), true);
  } catch (err) {
    const credentialProblem = admin.describeAdminCredentialError(err);
    if (credentialProblem) throw new HttpError(503, credentialProblem, 'server_credentials');
    throw new HttpError(401, 'Your session has expired. Sign in again.', 'unauthenticated');
  }

  const workspaceId = DEFAULT_WORKSPACE_ID;
  const db = admin.adminDb;
  const memberRef = db.collection(COLLECTIONS.members).doc(memberDocId(workspaceId, decoded.uid));
  // The CRM team is the source of truth for non-guest members (the workspace id is the CRM
  // organization id), so it is checked on every request, not only at bootstrap.
  const [snap, crmSnap] = await Promise.all([
    memberRef.get(),
    db.collection('organizations').doc(workspaceId).collection('users').doc(decoded.uid).get(),
  ]);
  const member = snap.exists ? (snap.data() as WorkspaceMember) : null;

  if (!opts.allowNonMember) {
    if (!member) throw new HttpError(403, 'You are not a member of this workspace.', 'not_member');
    if (member.status !== 'active') throw new HttpError(403, 'Your workspace access is suspended.', 'suspended');
    if (member.role !== 'guest' && (!crmSnap.exists || crmSnap.get('status') !== 'active')) {
      // Deactivated or removed in the CRM: suspend here too, so Firestore and Storage rules
      // (which read ws_members) stop serving them as well.
      await memberRef.set({ status: 'suspended', updatedAt: new Date().toISOString(), updatedBy: 'system' }, { merge: true }).catch(() => undefined);
      throw new HttpError(403, 'Your workspace access is suspended.', 'suspended');
    }
  }

  return {
    admin,
    db,
    uid: decoded.uid,
    email: (decoded.email || '').toLowerCase(),
    name: typeof decoded.name === 'string' ? decoded.name : '',
    picture: typeof decoded.picture === 'string' ? decoded.picture : null,
    workspaceId,
    member,
    principals: principalsFor(decoded.uid, workspaceId, member?.role, member?.teamspaceIds),
    requestId: Math.random().toString(36).slice(2, 10),
  };
}

/** Wrap a route handler: maps HttpError / unexpected errors to JSON with structured logs. */
export async function handle(label: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label, message }));
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}

export async function readJson<T>(request: Request, parse: (data: unknown) => T): Promise<T> {
  let data: unknown;
  try {
    data = await request.json();
  } catch {
    throw new HttpError(400, 'Invalid JSON body.', 'bad_request');
  }
  try {
    return parse(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid request.';
    throw new HttpError(400, message.slice(0, 500), 'bad_request');
  }
}

export const nowIso = () => new Date().toISOString();
