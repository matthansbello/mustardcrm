import type { WorkspaceMember } from '@/lib/workspace/shared/types';

/**
 * uids whose "@Display Name" appears in the text. Kept out of threadStore.ts (which pulls
 * in BlockNote) so comment composers outside the editor stay light.
 */
export function mentionsIn(text: string, members: WorkspaceMember[]): string[] {
  const lower = text.toLowerCase();
  return members.filter((m) => m.displayName && lower.includes(`@${m.displayName.toLowerCase()}`)).map((m) => m.uid);
}
