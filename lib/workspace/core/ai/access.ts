/**
 * "May this content go to a model on behalf of this person?" (notionprd.md §9.2: every AI call
 * checks the caller can view the source and only sends content they may see; never content of
 * pages marked "AI excluded", which is inherited; AI can be off per teamspace).
 *
 * Framework-free (Next routes + Cloud Functions). Reuse one checker per request: it caches
 * ancestor pages and teamspaces.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS } from '../../shared/config';
import { canView } from '../../shared/permissions';
import type { Page, Principal } from '../../shared/types';

export type AiBlockReason = 'no_access' | 'excluded' | 'teamspace_off' | 'deleted';

export const AI_BLOCK_MESSAGE: Record<AiBlockReason, string> = {
  no_access: "You don't have access to this page.",
  excluded: 'This page is excluded from AI (set on it or on a page above it).',
  teamspace_off: 'AI is turned off for this teamspace.',
  deleted: 'This page is in the trash.',
};

type AiPageFields = Pick<Page, 'id' | 'workspaceId' | 'ancestorIds' | 'teamspaceId' | 'aiExcluded' | 'deletedAt' | 'acl'>;

export interface AiAccessChecker {
  /** Null when allowed. `principals: null` skips the view check (server jobs acting as the system). */
  check(page: AiPageFields): Promise<AiBlockReason | null>;
  /** Only the inherited exclusion / teamspace switch (no permission check). */
  excluded(page: AiPageFields): Promise<boolean>;
}

export function createAiAccessChecker(db: Firestore, principals: Principal[] | null): AiAccessChecker {
  const excludedPage = new Map<string, Promise<boolean>>();
  const teamspaceOn = new Map<string, Promise<boolean>>();

  const isExcludedId = (id: string): Promise<boolean> => {
    let p = excludedPage.get(id);
    if (!p) {
      p = db
        .collection(COLLECTIONS.pages)
        .doc(id)
        .get()
        .then((s) => s.exists && s.get('aiExcluded') === true)
        .catch(() => false);
      excludedPage.set(id, p);
    }
    return p;
  };

  const teamspaceEnabled = (id: string): Promise<boolean> => {
    let p = teamspaceOn.get(id);
    if (!p) {
      p = db
        .collection(COLLECTIONS.teamspaces)
        .doc(id)
        .get()
        .then((s) => !s.exists || s.get('aiEnabled') !== false)
        .catch(() => true);
      teamspaceOn.set(id, p);
    }
    return p;
  };

  async function blockedBySettings(page: AiPageFields): Promise<AiBlockReason | null> {
    if (page.aiExcluded === true) return 'excluded';
    const ancestors = Array.isArray(page.ancestorIds) ? page.ancestorIds : [];
    const flags = await Promise.all(ancestors.map(isExcludedId));
    if (flags.some(Boolean)) return 'excluded';
    if (page.teamspaceId && !(await teamspaceEnabled(page.teamspaceId))) return 'teamspace_off';
    return null;
  }

  return {
    async check(page) {
      if (page.deletedAt) return 'deleted';
      if (principals && !canView(page as Page, principals)) return 'no_access';
      return blockedBySettings(page);
    },
    async excluded(page) {
      return (await blockedBySettings(page)) !== null;
    },
  };
}
