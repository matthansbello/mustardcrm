import 'server-only';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { canView } from '@/lib/workspace/shared/permissions';
import type { Database, Page } from '@/lib/workspace/shared/types';
import type { MyTask } from '@/lib/workspace/shared/workItems';
import type { WsContext } from './context';

const LIMIT = 300;

/**
 * Open rows where a person property includes the caller (computed.assigneeIds, kept by the
 * wsOnRowWritten function), filtered to what they can read. Admin SDK because the client
 * rules can only prove row queries through `aclReaders`.
 */
export async function listMyTasks(ctx: WsContext): Promise<{ tasks: MyTask[]; truncated: boolean }> {
  const snap = await ctx.db
    .collection(COLLECTIONS.pages)
    .where('workspaceId', '==', ctx.workspaceId)
    .where('computed.assigneeIds', 'array-contains', ctx.uid)
    .where('computed.done', '==', false)
    .where('deletedAt', '==', null)
    .limit(LIMIT)
    .get();
  const rows = snap.docs
    .map((d) => ({ ...(d.data() as Page), id: d.id }))
    .filter((p) => p.databaseId && !p.isTemplate && !p.archivedAt && !p.workspaceTemplateId && canView(p, ctx.principals));

  const dbIds = [...new Set(rows.map((r) => r.databaseId as string))];
  const titles = new Map<string, string>();
  for (let i = 0; i < dbIds.length; i += 100) {
    const snaps = await ctx.db.getAll(...dbIds.slice(i, i + 100).map((id) => ctx.db.collection(COLLECTIONS.databases).doc(id)));
    snaps.forEach((s) => s.exists && titles.set(s.id, (s.data() as Database).title || 'Untitled database'));
  }
  const tasks = rows.map((p) => ({
    id: p.id,
    title: p.title,
    icon: p.icon ?? null,
    databaseId: p.databaseId as string,
    databaseTitle: titles.get(p.databaseId as string) || 'Untitled database',
    dueAt: typeof p.computed?.dueAt === 'string' ? p.computed.dueAt : null,
    lastEditedAt: p.lastEditedAt,
  }));
  return { tasks, truncated: snap.size >= LIMIT };
}
