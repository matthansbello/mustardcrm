import 'server-only';
import { NextResponse } from 'next/server';
import { SHARED_ORG_ID } from '@/lib/auth/domains';
import type { UserRole } from '@/types';

/**
 * Auth for CRM server routes: a valid, unrevoked Firebase ID token whose owner is an
 * active member of the shared CRM organization. Routes use this only where the client
 * can't be trusted to see everything (contacts are per-person; see ADR-021).
 */
export class CrmHttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string
  ) {
    super(message);
  }
}

export interface CrmContext {
  admin: typeof import('@/lib/firebase/admin');
  uid: string;
  role: UserRole;
  orgId: string;
}

export async function getCrmContext(request: Request): Promise<CrmContext> {
  const admin = await import('@/lib/firebase/admin');
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) throw new CrmHttpError(401, 'Sign in to continue.', 'unauthenticated');
  let uid: string;
  try {
    uid = (await admin.adminAuth.verifyIdToken(header.slice(7), true)).uid;
  } catch (err) {
    const credentialProblem = admin.describeAdminCredentialError(err);
    if (credentialProblem) throw new CrmHttpError(503, credentialProblem, 'server_credentials');
    throw new CrmHttpError(401, 'Your session has expired. Sign in again.', 'unauthenticated');
  }
  const orgId = SHARED_ORG_ID;
  const me = await admin.adminDb.collection('organizations').doc(orgId).collection('users').doc(uid).get();
  if (!me.exists || me.get('status') !== 'active') throw new CrmHttpError(403, 'You are not an active member of this workspace.', 'not_member');
  return { admin, uid, role: me.get('role') as UserRole, orgId };
}

export const isCrmAdmin = (ctx: CrmContext) => ctx.role === 'admin';
export const isCrmManager = (ctx: CrmContext) => ctx.role === 'admin' || ctx.role === 'manager';

/** Can this person see this contact? Admins see every contact (ADR-021). */
export function canSeeContact(ctx: CrmContext, contact: { visibleTo?: unknown }): boolean {
  return isCrmAdmin(ctx) || (Array.isArray(contact.visibleTo) && contact.visibleTo.includes(ctx.uid));
}

export async function handleCrm(label: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CrmHttpError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'crm', label, message: err instanceof Error ? err.message : String(err) }));
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
