import 'server-only';
import { FieldValue } from 'firebase-admin/firestore';
import { APP_NAME, COLLECTIONS, DEFAULT_TIMEZONE, GENERAL_TEAMSPACE_SUFFIX } from '@/lib/workspace/shared/config';
import { memberToken, principalsFor, workspaceRoleFromCrm } from '@/lib/workspace/shared/permissions';
import { keyAfter } from '@/lib/workspace/shared/sortKey';
import type { Teamspace, Workspace, WorkspaceMember, WorkspaceRole } from '@/lib/workspace/shared/types';
import { HttpError, memberDocId, nowIso, type WsContext } from './context';

interface CrmUser {
  role?: string;
  status?: string;
  displayName?: string;
  photoURL?: string;
}

/**
 * Make sure the workspace, its General teamspace and the caller's membership exist.
 *
 * Membership mirrors the CRM (ADR-003): anyone who is an active member of the CRM's shared
 * organization (organizations/{MUSTARD_WORKSPACE_ID}/users/{uid}) is a workspace member.
 * CRM admins become workspace admins; the first admin to open the workspace becomes owner.
 * A CRM user who is deactivated is suspended here too. The CRM itself is only read.
 */
export async function bootstrapWorkspace(ctx: WsContext): Promise<{
  workspace: Workspace;
  member: WorkspaceMember;
  teamspaces: Teamspace[];
}> {
  const { db, workspaceId, uid } = ctx;
  const crmOrgRef = db.collection('organizations').doc(workspaceId);
  const crmUserSnap = await crmOrgRef.collection('users').doc(uid).get();
  const crmUser = crmUserSnap.exists ? (crmUserSnap.data() as CrmUser) : null;

  const wsRef = db.collection(COLLECTIONS.workspaces).doc(workspaceId);
  const memberRef = db.collection(COLLECTIONS.members).doc(memberDocId(workspaceId, uid));
  const generalId = `${workspaceId}_${GENERAL_TEAMSPACE_SUFFIX}`;
  const generalRef = db.collection(COLLECTIONS.teamspaces).doc(generalId);
  const now = nowIso();

  const result = await db.runTransaction(async (tx) => {
    const [wsSnap, memberSnap, generalSnap, crmOrgSnap] = await Promise.all([
      tx.get(wsRef),
      tx.get(memberRef),
      tx.get(generalRef),
      tx.get(crmOrgRef),
    ]);
    const existing = memberSnap.exists ? (memberSnap.data() as WorkspaceMember) : null;

    // --- Who is this? ---------------------------------------------------------
    const crmActive = !!crmUser && crmUser.status === 'active';
    if (!crmActive && !existing) {
      return { denied: 'You need to be a member of the Mustard CRM workspace to use the workspace.' as const };
    }
    if (existing && existing.role !== 'guest' && !crmActive) {
      // Deactivated or removed in the CRM → suspended here. The CRM is the source of truth
      // for non-guests (wsOnCrmUserWritten mirrors it too); guests are managed here only.
      tx.set(memberRef, { status: 'suspended', updatedAt: now, updatedBy: 'system' }, { merge: true });
      return { denied: 'Your workspace access has been suspended.' as const };
    }
    if (existing && existing.role === 'guest' && existing.status === 'suspended') {
      return { denied: 'Your workspace access has been suspended.' as const };
    }
    // A non-guest who is active in the CRM again is re-activated below.

    // --- Workspace -------------------------------------------------------------
    let workspace: Workspace;
    const isNew = !wsSnap.exists;
    if (isNew) {
      const crmName = (crmOrgSnap.data() as { name?: string } | undefined)?.name;
      workspace = {
        id: workspaceId,
        workspaceId,
        name: crmName || APP_NAME,
        domainAllowlist: [],
        // Filled in by the first CRM admin who opens the workspace.
        ownerId: '',
        settings: { defaultRole: 'member', aiEnabled: false, timezone: DEFAULT_TIMEZONE, integrations: {} },
        createdAt: now,
        createdBy: uid,
        updatedAt: now,
        updatedBy: uid,
      };
      if (crmUser?.role !== 'admin') tx.set(wsRef, workspace);
    } else {
      workspace = wsSnap.data() as Workspace;
    }

    // --- General teamspace -----------------------------------------------------
    let general: Teamspace;
    if (!generalSnap.exists) {
      general = {
        id: generalId,
        workspaceId,
        name: 'General',
        icon: '🏠',
        description: 'Shared with everyone at MustardHQ.',
        visibility: 'open',
        memberIds: [uid],
        defaultPageRole: 'can_edit',
        sortKey: keyAfter(null),
        createdAt: now,
        createdBy: uid,
        updatedAt: now,
        updatedBy: uid,
      };
      tx.set(generalRef, general);
    } else {
      general = generalSnap.data() as Teamspace;
    }

    // --- Membership --------------------------------------------------------------
    let role: WorkspaceRole;
    const crmAdmin = crmUser?.role === 'admin';
    if (existing?.role === 'owner' || existing?.role === 'guest') role = existing.role;
    else if (crmAdmin && (!workspace.ownerId || workspace.ownerId === uid)) {
      role = 'owner';
      if (!workspace.ownerId) {
        workspace = { ...workspace, ownerId: uid };
        if (isNew) tx.set(wsRef, workspace);
        else tx.update(wsRef, { ownerId: uid, updatedAt: now, updatedBy: 'system' });
      }
    } else role = workspaceRoleFromCrm(crmUser?.role);

    const teamspaceIds = existing?.teamspaceIds?.length ? existing.teamspaceIds : [general.id];
    const member: WorkspaceMember = {
      id: memberDocId(workspaceId, uid),
      workspaceId,
      uid,
      email: ctx.email || existing?.email || '',
      displayName: ctx.name || crmUser?.displayName || existing?.displayName || ctx.email.split('@')[0] || 'Member',
      photoURL: ctx.picture || crmUser?.photoURL || existing?.photoURL || null,
      role,
      teamspaceIds,
      status: 'active',
      createdAt: existing?.createdAt || now,
      createdBy: existing?.createdBy || 'system',
      updatedAt: now,
      updatedBy: 'system',
    };
    // `principals` lets security rules match teamspace tokens with hasAny().
    tx.set(memberRef, { ...member, principals: principalsFor(uid, workspaceId, role, teamspaceIds) });
    // Keep the General teamspace's member list in step (Phase 2 teamspace UI lists it).
    if (generalSnap.exists && role !== 'guest' && !(general.memberIds || []).includes(uid) && teamspaceIds.includes(general.id)) {
      tx.update(generalRef, { memberIds: FieldValue.arrayUnion(uid) });
    }
    return { workspace, member, general };
  });

  if ('denied' in result) throw new HttpError(403, result.denied!, 'not_member');

  const teamspacesSnap = await db.collection(COLLECTIONS.teamspaces).where('workspaceId', '==', workspaceId).get();
  const teamspaces = teamspacesSnap.docs.map((d) => d.data() as Teamspace);
  return { workspace: result.workspace, member: result.member, teamspaces };
}

export { memberToken };
