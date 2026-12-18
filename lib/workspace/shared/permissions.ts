/**
 * Permission helpers shared by the server (ACL computation), the UI (what to show) and
 * tests. firestore.rules re-implements `canView` / `canEdit` against the flattened
 * `aclReaders` / `aclWriters` arrays these helpers produce. See notionprd.md §4 and
 * docs/decisions.md (ADR-004).
 */
import type { Page, PageAcl, PageRole, Permission, Principal, WorkspaceRole } from './types';

export const ROLE_RANK: Record<PageRole, number> = {
  can_view: 1,
  can_comment: 2,
  can_edit: 3,
  full_access: 4,
};

export const ROLE_LABEL: Record<PageRole, string> = {
  full_access: 'Full access',
  can_edit: 'Can edit',
  can_comment: 'Can comment',
  can_view: 'Can view',
};

const ACL_BUCKET: Record<PageRole, keyof PageAcl> = {
  full_access: 'owners',
  can_edit: 'editors',
  can_comment: 'commenters',
  can_view: 'viewers',
};

const BUCKET_ROLE: Record<keyof PageAcl, PageRole> = {
  owners: 'full_access',
  editors: 'can_edit',
  commenters: 'can_comment',
  viewers: 'can_view',
};

export const memberToken = (workspaceId: string): Principal => `ws:${workspaceId}:member`;
export const teamspaceToken = (teamspaceId: string): Principal => `ts:${teamspaceId}`;

export const isGroupPrincipal = (p: Principal) => p.startsWith('ws:') || p.startsWith('ts:');

export function emptyAcl(): PageAcl {
  return { owners: [], editors: [], commenters: [], viewers: [] };
}

/** Principal → strongest role, from an ACL. */
export function aclToMap(acl: PageAcl | null | undefined): Map<Principal, PageRole> {
  const map = new Map<Principal, PageRole>();
  if (!acl) return map;
  (Object.keys(BUCKET_ROLE) as (keyof PageAcl)[]).forEach((bucket) => {
    for (const principal of acl[bucket] || []) {
      const role = BUCKET_ROLE[bucket];
      const prev = map.get(principal);
      if (!prev || ROLE_RANK[role] > ROLE_RANK[prev]) map.set(principal, role);
    }
  });
  return map;
}

export function mapToAcl(map: Map<Principal, PageRole>): PageAcl {
  const acl = emptyAcl();
  const sorted = [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [principal, role] of sorted) acl[ACL_BUCKET[role]].push(principal);
  return acl;
}

/**
 * Effective ACL of a page.
 * - Inheriting pages start from the parent's effective ACL.
 * - Explicit permissions are applied on top; an explicit permission on this page
 *   overrides the inherited role for that principal (it can raise or lower it).
 */
export function computeAcl(
  explicit: Permission[],
  inheritPermissions: boolean,
  parentAcl: PageAcl | null | undefined
): PageAcl {
  const map = inheritPermissions ? aclToMap(parentAcl) : new Map<Principal, PageRole>();
  for (const perm of explicit) map.set(perm.principal, perm.role);
  return mapToAcl(map);
}

/** Flattened arrays stored on the page for security rules and queries. */
export function flattenAcl(acl: PageAcl): { aclReaders: Principal[]; aclWriters: Principal[] } {
  const writers = new Set([...acl.owners, ...acl.editors]);
  const readers = new Set([...writers, ...acl.commenters, ...acl.viewers]);
  return { aclReaders: [...readers].sort(), aclWriters: [...writers].sort() };
}

/** All principals the user acts as. Guests never get the workspace member token. */
export function principalsFor(
  uid: string,
  workspaceId: string,
  workspaceRole: WorkspaceRole | null | undefined,
  teamspaceIds: string[] = []
): Principal[] {
  const out: Principal[] = [uid];
  if (workspaceRole && workspaceRole !== 'guest') {
    out.push(memberToken(workspaceId));
    for (const id of teamspaceIds) out.push(teamspaceToken(id));
  }
  return out;
}

/** Strongest role any of the user's principals holds on the page, or null. */
export function effectiveRole(acl: PageAcl | null | undefined, principals: Principal[]): PageRole | null {
  const map = aclToMap(acl);
  let best: PageRole | null = null;
  for (const p of principals) {
    const role = map.get(p);
    if (role && (!best || ROLE_RANK[role] > ROLE_RANK[best])) best = role;
  }
  return best;
}

export function roleAtLeast(role: PageRole | null | undefined, min: PageRole): boolean {
  return !!role && ROLE_RANK[role] >= ROLE_RANK[min];
}

type AclHolder = Pick<Page, 'acl'>;

export const canView = (page: AclHolder, principals: Principal[]) =>
  roleAtLeast(effectiveRole(page.acl, principals), 'can_view');
export const canComment = (page: AclHolder, principals: Principal[]) =>
  roleAtLeast(effectiveRole(page.acl, principals), 'can_comment');
export const canEdit = (page: AclHolder, principals: Principal[]) =>
  roleAtLeast(effectiveRole(page.acl, principals), 'can_edit');
export const hasFullAccess = (page: AclHolder, principals: Principal[]) =>
  roleAtLeast(effectiveRole(page.acl, principals), 'full_access');

/** Workspace admins (owner/admin) can manage any page they can see. */
export const isWorkspaceAdmin = (role: WorkspaceRole | null | undefined) => role === 'owner' || role === 'admin';

/** Map a CRM role (organizations/{org}/users) to a workspace role. */
export function workspaceRoleFromCrm(crmRole: string | null | undefined): WorkspaceRole {
  if (crmRole === 'admin') return 'admin';
  return 'member';
}

/** Default explicit permissions for a brand-new top-level page. */
export function defaultRootPermissions(
  creatorUid: string,
  workspaceId: string,
  section: 'teamspace' | 'private'
): Permission[] {
  const perms: Permission[] = [{ principal: creatorUid, role: 'full_access' }];
  if (section === 'teamspace') perms.push({ principal: memberToken(workspaceId), role: 'can_edit' });
  return perms;
}
