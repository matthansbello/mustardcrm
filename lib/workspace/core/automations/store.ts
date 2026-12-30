/**
 * The automation engine's view of storage. The engine (./engine.ts) depends only on this
 * interface so it runs the same in the Next.js routes (buttons, webhooks, retries), in Cloud
 * Functions (Firestore triggers, the scheduler) and in unit tests (an in-memory fake).
 * The Admin SDK implementation is ./firestoreStore.ts.
 */
import type { NotifyInput } from '../records';
import type { AutomationRun, Database, Page, Principal, PropertyValue, WorkspaceRole } from '../../shared/types';

/** Stamped on every write an automation (or button) makes. */
export interface WriteMeta {
  /** `automation:{id}` for automations; the clicking user's uid for buttons. */
  actor: string;
  /** Stored as `page.automationDepth` (only meaningful for `automation:` actors). */
  depth: number;
  now: string;
}

/** What the engine needs to know about a workspace member. */
export interface MemberInfo {
  uid: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  status: 'active' | 'invited' | 'suspended';
  principals: Principal[];
}

export interface PagePatch {
  title?: string;
  /** Field-level: only the listed properties change (null clears one). */
  properties?: Record<string, PropertyValue>;
  archivedAt?: string | null;
}

export interface CreateRowInput {
  database: Database;
  container: Page;
  title: string;
  properties: Record<string, PropertyValue>;
  /** A row template of `database` (isTemplate) whose icon, properties and content are copied first. */
  templateId?: string | null;
  source: NonNullable<Page['source']>;
}

/** A run log entry plus server-side extras kept for retries. */
export interface AutomationRunRecord extends AutomationRun {
  /** Inbound webhook body (capped), so a failed webhook run can be retried. */
  payload?: Record<string, unknown> | null;
  /** Button property that started the run (button_clicked). */
  propertyId?: string | null;
}

export interface AutomationStore {
  getDatabase(databaseId: string): Promise<Database | null>;
  getPage(pageId: string): Promise<Page | null>;
  getPages(pageIds: string[]): Promise<Page[]>;
  /** Rows of a database (not trashed, not templates), at most `limit`. */
  listRows(databaseId: string, limit: number): Promise<Page[]>;
  getMembers(workspaceId: string, uids: string[]): Promise<MemberInfo[]>;
  getWorkspaceTimezone(workspaceId: string): Promise<string>;

  updatePage(page: Page, patch: PagePatch, meta: WriteMeta): Promise<void>;
  createRow(input: CreateRowInput, meta: WriteMeta): Promise<Page>;
  /** Copy a row (properties, icon, content) next to the original. */
  duplicateRow(page: Page, database: Database, container: Page, meta: WriteMeta): Promise<Page>;
  notify(input: NotifyInput): Promise<number>;

  saveRun(run: AutomationRunRecord): Promise<void>;
  runExists(runId: string): Promise<boolean>;
  /** runCount + 1, lastRunAt, lastError (null on success). Skipped runs don't count. */
  recordResult(automationId: string, result: { at: string; error: string | null }): Promise<void>;
}
