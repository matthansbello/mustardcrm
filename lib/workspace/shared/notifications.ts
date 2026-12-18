/** Notification text and links, shared by the inbox, emails and the digest. */
import type { WsNotification } from './types';

export function describeNotification(n: Pick<WsNotification, 'type' | 'payload'>, actorName: string): string {
  const title = n.payload.pageTitle || 'Untitled';
  switch (n.type) {
    case 'mention':
      return `${actorName} mentioned you in “${title}”`;
    case 'comment':
      return `${actorName} commented on “${title}”`;
    case 'reply':
      return `${actorName} replied to a thread in “${title}”`;
    case 'assigned':
      return `${actorName} assigned you to “${title}”`;
    case 'reminder':
      return `Reminder: “${title}”`;
    case 'share':
      return `${actorName} shared “${title}” with you`;
    case 'automation':
      return `An automation updated “${title}”`;
    case 'ai_done':
      return `AI finished working on “${title}”`;
    case 'access_request':
      return `${actorName} asked to join ${String(n.payload.teamspaceName || 'a teamspace')}`;
    default:
      return `Update on “${title}”`;
  }
}

export function notificationLink(appUrl: string | undefined, n: Pick<WsNotification, 'workspaceId' | 'pageId' | 'payload'>): string {
  const base = appUrl || '';
  if (!n.pageId) {
    const ts = n.payload.teamspaceId ? `?teamspace=${encodeURIComponent(String(n.payload.teamspaceId))}` : '';
    return ts ? `${base}/w/${n.workspaceId}/teamspaces${ts}` : `${base}/w/${n.workspaceId}`;
  }
  const q = n.payload.threadId ? `?comment=${encodeURIComponent(String(n.payload.threadId))}` : n.payload.blockId ? `?block=${encodeURIComponent(String(n.payload.blockId))}` : '';
  return `${base}/w/${n.workspaceId}/p/${n.pageId}${q}`;
}
