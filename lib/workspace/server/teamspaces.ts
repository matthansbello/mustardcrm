import 'server-only';
import { FieldValue } from 'firebase-admin/firestore';
import { coreEnvFromProcess, notify, recordAudit } from '@/lib/workspace/core/records';
import { COLLECTIONS, GENERAL_TEAMSPACE_SUFFIX } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import { isWorkspaceAdmin, principalsFor, teamspaceToken } from '@/lib/workspace/shared/permissions';
import type { TeamspaceActionInput, TeamspaceCreateInput } from '@/lib/workspace/shared/schemas';
import { keyAfter, lastKey } from '@/lib/workspace/shared/sortKey';
import type { Page, Permission, Teamspace, WorkspaceMember } from '@/lib/workspace/shared/types';
import { memberDocId, HttpError, nowIso, type WsContext } from './context';
import { writePermissions } from './pages';

/**
 * Teamspaces (notionprd.md §7): open (anyone joins), closed (visible, request access) and
 * private (members only). Membership lives on both sides: `teamspace.memberIds` and each
 * member's `teamspaceIds`/`principals` (which the rules and page queries use), so both are
 * always updated together here.
 */

const tsCol = (ctx: WsContext) => ctx.db.collection(COLLECTIONS.teamspaces);
const isGeneral = (ts: Pick<Teamspace, 'id' | 'workspaceId'>) => ts.id === `${ts.workspaceId}_${GENERAL_TEAMSPACE_SUFFIX}`;

async function loadTs(ctx: WsContext, id: string): Promise<Teamspace> {
  const ts = (await tsCol(ctx).doc(id).get()).data() as Teamspace | undefined;
  if (!ts || ts.workspaceId !== ctx.workspaceId || ts.archivedAt) throw new HttpError(404, 'Teamspace not found.', 'not_found');
  return ts;
}

// The General teamspace is created by whoever opens the workspace first, so its creator is
// not an owner by default: only workspace admins (and explicitly named owners) manage it.
const isOwner = (ctx: WsContext, ts: Teamspace) =>
  isWorkspaceAdmin(ctx.member?.role) || (ts.ownerIds ?? (isGeneral(ts) ? [] : [ts.createdBy])).includes(ctx.uid);

function assertOwner(ctx: WsContext, ts: Teamspace) {
  if (!isOwner(ctx, ts)) throw new HttpError(403, 'Only teamspace owners and workspace admins can do that.', 'forbidden');
}

function assertNotGuest(ctx: WsContext) {
  if (!ctx.member || ctx.member.role === 'guest') throw new HttpError(403, 'Guests can’t join teamspaces.', 'forbidden');
}

/** Add/remove a teamspace on a member doc and refresh their principals. */
async function setMembership(ctx: WsContext, uid: string, teamspaceId: string, member: boolean) {
  const ref = ctx.db.collection(COLLECTIONS.members).doc(memberDocId(ctx.workspaceId, uid));
  await ctx.db.runTransaction(async (tx) => {
    const m = (await tx.get(ref)).data() as WorkspaceMember | undefined;
    if (!m) throw new HttpError(404, 'That person isn’t a workspace member.', 'not_found');
    if (member && m.role === 'guest') throw new HttpError(400, 'Guests can’t be added to teamspaces.', 'bad_request');
    const ids = new Set(m.teamspaceIds || []);
    if (member) ids.add(teamspaceId);
    else ids.delete(teamspaceId);
    const teamspaceIds = [...ids];
    tx.update(ref, { teamspaceIds, principals: principalsFor(uid, ctx.workspaceId, m.role, teamspaceIds), updatedAt: nowIso(), updatedBy: ctx.uid });
  });
  await tsCol(ctx)
    .doc(teamspaceId)
    .update({ memberIds: member ? FieldValue.arrayUnion(uid) : FieldValue.arrayRemove(uid), ...(member ? {} : { ownerIds: FieldValue.arrayRemove(uid) }), updatedAt: nowIso(), updatedBy: ctx.uid });
}

export async function createTeamspace(ctx: WsContext, input: TeamspaceCreateInput): Promise<Teamspace> {
  assertNotGuest(ctx);
  const existing = await tsCol(ctx).where('workspaceId', '==', ctx.workspaceId).get();
  const now = nowIso();
  const memberIds = [...new Set([ctx.uid, ...(input.memberIds || [])])];
  const ts: Teamspace = {
    id: newId(),
    workspaceId: ctx.workspaceId,
    name: input.name,
    icon: input.icon || '🏢',
    description: input.description || '',
    visibility: input.visibility,
    memberIds: [],
    ownerIds: [ctx.uid],
    defaultPageRole: input.defaultPageRole || 'can_edit',
    sortKey: keyAfter(lastKey(existing.docs.map((d) => d.data() as Teamspace))),
    archivedAt: null,
    createdAt: now,
    createdBy: ctx.uid,
    updatedAt: now,
    updatedBy: ctx.uid,
  };
  await tsCol(ctx).doc(ts.id).set(ts);
  for (const uid of memberIds) await setMembership(ctx, uid, ts.id, true).catch(() => undefined);
  await recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: 'teamspace.created', targetId: ts.id, targetTitle: ts.name, details: { visibility: ts.visibility } });
  return { ...ts, memberIds };
}

/**
 * Re-apply the teamspace's default role to its top-level pages (and their subtrees). Only
 * pages that still share with the teamspace are changed: a page whose owner removed the
 * teamspace from its sharing stays restricted.
 */
async function applyDefaultRole(ctx: WsContext, ts: Teamspace) {
  const token = teamspaceToken(ts.id);
  const roots = await ctx.db.collection(COLLECTIONS.pages).where('parentId', '==', ts.id).get();
  for (const doc of roots.docs) {
    const page = doc.data() as Page;
    if (page.parentType !== 'teamspace' || page.deletedAt) continue;
    if (!page.explicitPermissions.some((p) => p.principal === token)) continue;
    const perms: Permission[] = page.explicitPermissions.filter((p) => p.principal !== token);
    perms.push({ principal: token, role: ts.defaultPageRole });
    await writePermissions(ctx, page, perms, false);
  }
}

export async function teamspaceAction(ctx: WsContext, teamspaceId: string, input: TeamspaceActionInput): Promise<{ ok: true; teamspace?: Teamspace }> {
  const ts = await loadTs(ctx, teamspaceId);
  const audit = (action: Parameters<typeof recordAudit>[1]['action'], details?: Record<string, unknown>) =>
    recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action, targetId: ts.id, targetTitle: ts.name, details });

  switch (input.action) {
    case 'update': {
      assertOwner(ctx, ts);
      if (isGeneral(ts) && input.visibility && input.visibility !== 'open') throw new HttpError(400, 'The General teamspace is always open.', 'bad_request');
      const patch: Partial<Teamspace> = {};
      for (const key of ['name', 'icon', 'description', 'visibility', 'defaultPageRole', 'aiEnabled'] as const) {
        if (input[key] !== undefined) (patch as Record<string, unknown>)[key] = input[key];
      }
      await tsCol(ctx).doc(ts.id).update({ ...patch, updatedAt: nowIso(), updatedBy: ctx.uid });
      const next = { ...ts, ...patch };
      if (patch.defaultPageRole && patch.defaultPageRole !== ts.defaultPageRole) await applyDefaultRole(ctx, next);
      await audit('teamspace.updated', patch as Record<string, unknown>);
      return { ok: true, teamspace: next };
    }
    case 'join': {
      assertNotGuest(ctx);
      if (ts.visibility !== 'open' && !isWorkspaceAdmin(ctx.member?.role)) throw new HttpError(403, 'Ask a teamspace owner to add you.', 'forbidden');
      await setMembership(ctx, ctx.uid, ts.id, true);
      await audit('teamspace.member_added', { uid: ctx.uid, via: 'join' });
      return { ok: true };
    }
    case 'leave': {
      if (isGeneral(ts)) throw new HttpError(400, 'Everyone stays in the General teamspace.', 'bad_request');
      const owners = ts.ownerIds || [ts.createdBy];
      if (owners.length === 1 && owners[0] === ctx.uid && ts.memberIds.length > 1) throw new HttpError(400, 'Make someone else an owner before you leave.', 'bad_request');
      await setMembership(ctx, ctx.uid, ts.id, false);
      await audit('teamspace.member_removed', { uid: ctx.uid, via: 'leave' });
      return { ok: true };
    }
    case 'requestAccess': {
      assertNotGuest(ctx);
      if (ts.visibility === 'private') throw new HttpError(404, 'Teamspace not found.', 'not_found');
      const owners = ts.ownerIds?.length ? ts.ownerIds : [ts.createdBy];
      await notify(coreEnvFromProcess(ctx.db), {
        workspaceId: ctx.workspaceId,
        recipientIds: owners,
        type: 'access_request',
        actorId: ctx.uid,
        payload: { teamspaceId: ts.id, teamspaceName: ts.name, requesterId: ctx.uid, text: input.message || '' },
      });
      return { ok: true };
    }
    case 'addMembers': {
      assertOwner(ctx, ts);
      for (const uid of input.uids) await setMembership(ctx, uid, ts.id, true);
      if (input.owner) await tsCol(ctx).doc(ts.id).update({ ownerIds: FieldValue.arrayUnion(...input.uids) });
      await audit('teamspace.member_added', { uids: input.uids });
      return { ok: true };
    }
    case 'removeMember': {
      if (input.uid !== ctx.uid) assertOwner(ctx, ts);
      if (isGeneral(ts)) throw new HttpError(400, 'Everyone stays in the General teamspace.', 'bad_request');
      await setMembership(ctx, input.uid, ts.id, false);
      await audit('teamspace.member_removed', { uid: input.uid });
      return { ok: true };
    }
    case 'setOwner': {
      assertOwner(ctx, ts);
      if (!input.owner && (ts.ownerIds || []).filter((u) => u !== input.uid).length === 0) throw new HttpError(400, 'A teamspace needs at least one owner.', 'bad_request');
      if (input.owner && !ts.memberIds.includes(input.uid) && !isGeneral(ts)) await setMembership(ctx, input.uid, ts.id, true);
      await tsCol(ctx).doc(ts.id).update({ ownerIds: input.owner ? FieldValue.arrayUnion(input.uid) : FieldValue.arrayRemove(input.uid) });
      return { ok: true };
    }
  }
}
