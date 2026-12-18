# Mustard Workspace: Build Specification for the Coding Agent

> **What this is:** the full specification for building **Mustard Workspace**, an internal Notion-style workspace for MustardHQ. It covers pages and blocks, databases, real-time collaboration, work management, formulas, Google integrations and Gemini AI features, all on **Firebase**.
>
> **How to use this document:** work through the phases in order. Each phase lists what to build and its **Acceptance criteria**. A phase is done only when every criterion passes against the Firebase Emulator Suite and in staging. Do not skip ahead. Later phases depend on earlier data-model decisions.
>
> **Product name:** "Mustard Workspace" is a working name. Keep it in one config constant (`APP_NAME`) so it can be renamed.

---

## 0. Ground rules for the agent

1. **This project shares a Firebase project with an existing CRM.** You must not break it:
   - **Before writing any code**, inspect the existing project: Firestore collections, `firestore.rules`, `firestore.indexes.json`, `storage.rules`, deployed Cloud Functions, Auth providers and Hosting sites. Write what you find to `docs/existing-firebase-audit.md`.
   - **Never rename, delete or restructure existing CRM collections or functions.**
   - Put every new Firestore collection under the `ws_` prefix (e.g. `ws_pages`) so nothing can collide with the CRM.
   - **Merge** security rules and indexes with the existing ones. Never overwrite them. Keep CRM rules in their own clearly commented block.
   - Deploy Cloud Functions under a **separate functions codebase** (`"codebase": "workspace"` in `firebase.json`). A `firebase deploy --only functions` must never delete the CRM's functions.
   - Use a separate Hosting target or App Hosting backend for the web app.
   - If anything in the existing project conflicts with this spec, **stop and record it** in `docs/open-questions.md` instead of guessing.
2. **Use a staging Firebase project** (or the Emulator Suite) for all development. Deploy to the production project only at the end of each phase.
3. **TypeScript everywhere**, with `strict: true`. No `any` without a justifying comment.
4. **Shared logic lives in `packages/shared`**: types, Zod schemas, the formula engine and permission helpers. The web app, Cloud Functions and the collab server all import it.
5. **Security first.** Every Firestore and Storage path must have rules and rules unit tests. Secrets go in Google Secret Manager (`defineSecret`), never in code or client bundles.
6. **Never pin model or API versions from memory.** Read current docs for Firebase, Gemini, Google Calendar/Drive and the editor libraries when you start. Keep model IDs in config (see §9).
7. Commit in small, reviewable steps with conventional commit messages. Keep `CHANGELOG.md` and `docs/decisions.md` (ADR-style notes) up to date.

---

## 1. Tech stack

| Concern | Choice | Notes |
|---|---|---|
| Monorepo | pnpm workspaces + Turborepo | `apps/web`, `apps/collab`, `functions`, `packages/shared`, `packages/ui` |
| Web app | Next.js (App Router) + React + TypeScript | Deploy with **Firebase App Hosting** |
| Styling / UI | Tailwind CSS + shadcn/ui (Radix) + lucide-react | Light and dark themes |
| Block editor | **BlockNote** (built on TipTap/ProseMirror) | Native Yjs support. Fall back to raw TipTap only if a required custom block can't be built in BlockNote |
| Real-time collaboration | **Yjs** + **Hocuspocus** server on **Cloud Run** (`apps/collab`) | Authenticates with Firebase ID tokens and persists to Firestore + Cloud Storage |
| Presence | **Firebase Realtime Database** | Uses `onDisconnect()` for reliable online/offline status |
| Primary DB | **Cloud Firestore** | All `ws_*` collections |
| Files | **Cloud Storage for Firebase** | Uploads, Yjs snapshots, exports |
| Auth | **Firebase Auth**: Google sign-in only | Restricted to MustardHQ Google Workspace domain(s), set in config |
| Server logic | **Cloud Functions for Firebase (2nd gen)**, Node LTS | Triggers, callable functions, scheduled jobs |
| Background jobs | Cloud Tasks (via `onTaskDispatched`) + Cloud Scheduler | Automations, Calendar sync, AI batch jobs |
| Full-text search | **Typesense** (Typesense Cloud or self-hosted on Cloud Run) | Kept in sync by Firestore triggers. Firestore can't do full-text search |
| Semantic search | **Firestore vector search** with Gemini embeddings | Powers AI Q&A (RAG) |
| AI | **Gemini API** through **Genkit** in Cloud Functions | Server-side only. Keys in Secret Manager |
| Tables / lists | TanStack Table + TanStack Virtual | Virtualise anything with more than about 100 rows |
| Drag and drop | dnd-kit | Board view, sidebar tree, block reordering |
| Calendar view | FullCalendar (React) | Month, week and day views |
| Timeline view | Custom component built on TanStack Virtual | Gantt-style bars, dependencies optional |
| Charts | Recharts | Chart view and dashboard widgets |
| Client state | TanStack Query + Zustand | Firestore listeners wrapped in query hooks |
| Validation | Zod | Shared schemas in `packages/shared` |
| Email | Firebase "Trigger Email" extension, or the existing transactional email provider if MustardHQ already has one | Notification digests |
| Push | Firebase Cloud Messaging (web push) | Optional, Phase 3 |
| Testing | Vitest, `@firebase/rules-unit-testing`, Playwright, Firebase Emulator Suite | |
| CI/CD | GitHub Actions | Lint, typecheck, unit, rules and e2e tests, preview deploys |
| Monitoring | Cloud Logging, Error Reporting, Sentry (web) | |

---

## 2. Repository structure

```
mustard-workspace/
├─ apps/
│  ├─ web/                 # Next.js app
│  │  ├─ app/              # routes: /w/[workspaceId]/p/[pageId], /share/[token], /settings ...
│  │  ├─ components/       # editor, sidebar, database views, comments, etc.
│  │  ├─ lib/firebase/     # client SDK init, typed converters, query hooks
│  │  └─ lib/editor/       # BlockNote schema, custom blocks, slash menu
│  └─ collab/              # Hocuspocus server (Cloud Run): auth, persistence, snapshots
├─ functions/              # Cloud Functions codebase "workspace"
│  ├─ src/triggers/        # Firestore triggers (ACL propagation, search sync, automations)
│  ├─ src/callable/        # callable/HTTPS functions (AI, sharing, integrations)
│  ├─ src/scheduled/       # cron jobs (reminders, Calendar resync, snapshot compaction)
│  ├─ src/integrations/    # google-calendar, google-drive, google-sheets, gmail, google-chat
│  └─ src/ai/              # Genkit flows
├─ packages/
│  ├─ shared/              # types, zod schemas, formula engine, permission helpers, constants
│  └─ ui/                  # shared React components
├─ firestore.rules         # MERGED with existing CRM rules
├─ firestore.indexes.json  # MERGED with existing CRM indexes
├─ storage.rules
├─ database.rules.json     # Realtime Database (presence)
├─ firebase.json
└─ docs/
```

---

## 3. Data model (Firestore)

All collections are top-level with the `ws_` prefix. Top-level collections (instead of deep nesting) keep collection-group queries and security rules simple. Every document has `workspaceId`, `createdAt`, `createdBy`, `updatedAt` and `updatedBy`.

### 3.1 Workspace and membership

```ts
// ws_workspaces/{workspaceId}
{ name, iconUrl?, domainAllowlist: string[], ownerId, settings: { defaultRole, aiEnabled, integrations: {...} } }

// ws_members/{workspaceId}_{uid}
{ workspaceId, uid, email, displayName, photoURL, role: 'owner'|'admin'|'member'|'guest', teamspaceIds: string[], status: 'active'|'invited'|'suspended' }

// ws_teamspaces/{teamspaceId}
{ workspaceId, name, icon, description, visibility: 'open'|'closed'|'private', memberIds: string[], defaultPageRole }
```

### 3.2 Pages

A **page** is anything in the sidebar tree **or** a database row. Database rows are pages with `databaseId` set.

```ts
// ws_pages/{pageId}
{
  workspaceId, teamspaceId: string | null,
  parentType: 'workspace'|'teamspace'|'page'|'database',
  parentId: string | null,
  ancestorIds: string[],           // root → direct parent; used for breadcrumbs, moves, ACL
  sortKey: string,                 // fractional index (use the `fractional-indexing` package)
  title: string,
  icon?: { type: 'emoji'|'image', value: string },
  cover?: { url: string, positionY: number },
  databaseId: string | null,       // set if this page is a database row
  properties: Record<propertyId, PropertyValue>,  // for database rows
  computed: Record<propertyId, unknown>,          // cached formula/rollup values (server-written)
  isDatabaseContainer: boolean,    // a page that is a full-page database
  ydocRef: string,                 // pointer to the Yjs document id (same as pageId)
  plainTextPreview: string,        // first ~500 chars, server-written, for previews
  acl: { owners: string[], editors: string[], commenters: string[], viewers: string[] }, // EFFECTIVE, server-computed
  explicitPermissions: Permission[],   // permissions set directly on this page
  inheritPermissions: boolean,
  publicShare: { enabled: boolean, token?: string, allowDuplicate: boolean, indexable: false },
  locked: boolean,
  archivedAt: Timestamp | null,    // "Archive": hidden from sidebar and search by default
  deletedAt: Timestamp | null,     // "Trash": purged after 30 days
  templateOf?: databaseId,         // set if this page is a database template
  lastEditedAt, lastEditedBy
}
```

**Page content is NOT stored in Firestore fields.** It lives in a Yjs document (§5). Firestore holds only metadata, `plainTextPreview` and a pointer.

### 3.3 Databases, properties and views

```ts
// ws_databases/{databaseId}
{
  workspaceId, containerPageId,       // the page that hosts it (full-page or inline)
  title, description,
  properties: Record<propertyId, PropertyDef>,  // the schema
  propertyOrder: propertyId[],
  titlePropertyId: propertyId,
  defaultTemplateId?: pageId,
  rowCount: number                    // maintained by trigger
}

type PropertyDef =
 | { id, name, type: 'title' }
 | { id, name, type: 'text' }
 | { id, name, type: 'number', format: 'number'|'percent'|'currency', currency?: 'NGN'|'USD'|'GBP'|'EUR', decimals?: number }
 | { id, name, type: 'select'|'multi_select', options: {id, name, color}[] }
 | { id, name, type: 'status', groups: { todo: Option[], inProgress: Option[], complete: Option[] } }
 | { id, name, type: 'date', includeTime: boolean, dateFormat, timezone?: string, syncToGoogleCalendar?: CalendarSyncConfig }
 | { id, name, type: 'person', allowMultiple: boolean }
 | { id, name, type: 'files' }
 | { id, name, type: 'checkbox' }
 | { id, name, type: 'url'|'email'|'phone' }
 | { id, name, type: 'relation', targetDatabaseId, twoWay: boolean, reversePropertyId?: propertyId, limit?: number }
 | { id, name, type: 'rollup', relationPropertyId, targetPropertyId, aggregation: RollupAggregation }
 | { id, name, type: 'formula', expression: string, compiled?: string, resultType?: FormulaType }
 | { id, name, type: 'created_time'|'created_by'|'last_edited_time'|'last_edited_by' }
 | { id, name, type: 'unique_id', prefix?: string }      // e.g. "TASK-123"
 | { id, name, type: 'button', actions: AutomationAction[] }
 | { id, name, type: 'crm_link', crmCollection: string }  // links to existing CRM records (see §11)
 | { id, name, type: 'ai_autofill', instruction: string, sourcePropertyIds: propertyId[], outputType: 'text'|'select'|'multi_select'|'number' }

// ws_views/{viewId}
{
  workspaceId, databaseId, name,
  type: 'table'|'board'|'calendar'|'timeline'|'list'|'gallery'|'chart'|'form',
  sortKey,
  filter: FilterGroup,          // nested AND/OR groups, max depth 3
  sorts: { propertyId, direction }[],
  groupBy?: { propertyId, hideEmpty, order },
  subGroupBy?: { propertyId },
  visibleProperties: propertyId[],
  propertyWidths: Record<propertyId, number>,
  calculations: Record<propertyId, 'count'|'count_empty'|'count_not_empty'|'percent_empty'|'sum'|'avg'|'min'|'max'|'median'|'range'|'earliest'|'latest'|'checked'|'unchecked'>,
  // type-specific:
  board?: { cardPreview: 'none'|'cover'|'content', cardSize },
  calendar?: { datePropertyId, showWeekends },
  timeline?: { startPropertyId, endPropertyId, zoom: 'day'|'week'|'month'|'quarter' },
  gallery?: { cardPreview, cardSize, fitImage },
  chart?: { chartType: 'bar'|'line'|'donut', xPropertyId, yAggregation, groupPropertyId? },
  form?: { fields: FormField[], isPublic: boolean, publicToken?: string, submitMessage }
}
```

### 3.4 Collaboration and activity

```ts
// ws_comments/{commentId}
{ workspaceId, pageId, threadId, blockId?: string, anchor?: { yRelativeStart, yRelativeEnd }, // inline comments anchor to Yjs RelativePositions
  propertyId?: string, body: RichText, mentions: Mention[], resolvedAt?, resolvedBy?, reactions: Record<emoji, uid[]> }

// ws_notifications/{notificationId}
{ workspaceId, recipientId, type: 'mention'|'comment'|'reply'|'assigned'|'reminder'|'share'|'automation'|'ai_done',
  pageId?, actorId?, payload, readAt: Timestamp|null, emailedAt?: Timestamp }

// ws_activity/{activityId}       // page history feed ("Updates")
{ workspaceId, pageId, actorId, kind: 'edited'|'property_changed'|'created'|'moved'|'commented'|'shared'|'restored', diff?: {...}, at }

// ws_versions/{versionId}        // content snapshots
{ workspaceId, pageId, storagePath, createdAt, createdBy, label?: string, sizeBytes }

// ws_reminders/{reminderId}
{ workspaceId, pageId, propertyId?, blockId?, userIds: string[], fireAt: Timestamp, firedAt?: Timestamp }

// ws_favorites/{uid}_{pageId}, ws_recents/{uid}_{pageId}
```

### 3.5 Automations, integrations and AI

```ts
// ws_automations/{automationId}
{ workspaceId, databaseId, name, enabled, trigger: AutomationTrigger, conditions?: FilterGroup, actions: AutomationAction[], runCount, lastRunAt, lastError? }

// ws_automation_runs/{runId}      // audit log, TTL 30 days
{ automationId, pageId, status: 'success'|'failed'|'skipped', error?, startedAt, finishedAt, depth }

// ws_integrations/{uid}_{provider}   // per-user Google OAuth link (tokens NOT stored here, see §8)
{ uid, provider: 'google', scopes: string[], connectedAt, email, status }

// ws_calendar_links/{linkId}
{ workspaceId, pageId, databaseId, propertyId, calendarId, googleEventId, etag, lastSyncedAt, direction: 'push'|'two_way' }

// ws_embeddings/{chunkId}        // for semantic search / RAG
{ workspaceId, pageId, chunkIndex, text, embedding: VectorValue, acl: {...copy of page acl}, updatedAt }

// ws_ai_usage/{workspaceId}_{yyyymm}_{uid}
{ requests, inputTokens, outputTokens, estimatedCostUsd }
```

### 3.6 Required indexes (start list, expand as needed)

- `ws_pages`: `(workspaceId, parentId, deletedAt, sortKey)`, `(workspaceId, databaseId, deletedAt)`, `(workspaceId, teamspaceId, parentType, sortKey)`, `(workspaceId, acl.viewers array-contains, lastEditedAt desc)`
- `ws_notifications`: `(recipientId, readAt, createdAt desc)`
- `ws_reminders`: `(firedAt, fireAt)`
- `ws_embeddings`: vector index on `embedding` (dimension = the chosen embedding model's output size), filtered by `workspaceId`

---

## 4. Permissions model

**Roles** at page level: `full_access` (owner) > `can_edit` > `can_comment` > `can_view`.
**Workspace roles:** owner, admin, member, guest. Guests see only pages shared with them explicitly.

**Inheritance:** a page inherits its parent's permissions unless `inheritPermissions === false`. Firestore rules can't walk ancestors, so:

1. Each page stores `explicitPermissions` (set by users) and a server-computed effective `acl`.
2. The Cloud Function `onPagePermissionsChanged` recomputes `acl` for the page **and all descendants** (query by `ancestorIds array-contains pageId`). It writes in batches of up to 500 and uses Cloud Tasks for large trees.
3. Moves (a change in `parentId`) update `ancestorIds` and recompute `acl` for the whole moved subtree.
4. Teamspace membership changes recompute the `acl` of every page in that teamspace.
5. **Clients can never write `acl`, `computed`, `ancestorIds` or `plainTextPreview`.** Enforce this in the rules.

**Firestore rules pattern:**

```
function isMember(ws) { return exists(/databases/$(database)/documents/ws_members/$(ws + '_' + request.auth.uid)); }
function canView(p)  { return request.auth.uid in p.acl.viewers || request.auth.uid in p.acl.commenters || canEdit(p); }
function canEdit(p)  { return request.auth.uid in p.acl.editors || request.auth.uid in p.acl.owners; }
```

To keep `acl` arrays small, put individual UIDs in them only for **explicit** shares. Workspace-wide or teamspace-wide access is represented as group tokens (e.g. `"ws:{id}:member"`, `"ts:{id}"`). The rule checks those tokens against custom claims set on the user's ID token by a function whenever membership changes. **Document this design in `docs/decisions.md`.**

**Public sharing:** pages with `publicShare.enabled` are served read-only through `/share/[token]`. A server route reads them with the Admin SDK after it validates the token. Public pages are never exposed by direct Firestore client reads.

**Collab server auth:** Hocuspocus `onAuthenticate` verifies the Firebase ID token, loads the page and rejects the connection unless the user can view. It sets `connection.readOnly = true` for viewers and commenters.

**Acceptance (applies to all phases):** rules tests cover every role on every collection, including guests, public tokens, revoked access and moved pages.

---

## 5. Real-time collaboration architecture

```
Browser (BlockNote + y-prosemirror) ⇄ WebSocket ⇄ Hocuspocus (Cloud Run, min instances = 1)
                                                    │
                                   onLoadDocument / onStoreDocument
                                                    │
                     Cloud Storage: ydocs/{pageId}/snapshot.bin (latest merged state)
                     Firestore:     ws_pages/{pageId} metadata (plainTextPreview, lastEditedAt/By)
```

- **One Yjs document per page.** The block content lives in a `Y.XmlFragment` named `"blocks"`.
- **Persistence:** on `onStoreDocument` (debounced 2s, max wait 10s), encode the state with `Y.encodeStateAsUpdate` and write it to Storage. Firestore's 1 MB document limit makes it the wrong place for large documents.
- **Derived data on store:** extract plain text, `@mentions`, checklist items, links to other pages (for backlinks) and headings, then write the derived metadata to Firestore. Mentions that are new since the last store produce notifications.
- **Version snapshots:** every 10 minutes of active editing, and before any restore, copy the snapshot to `versions/{pageId}/{timestamp}.bin` and create a `ws_versions` doc. Keep 30 days of history. A scheduled job thins older versions to one per day.
- **Offline:** use `y-indexeddb` on the client so edits survive refresh and short disconnects, and sync on reconnect. Show a clear "Offline: changes will sync" indicator.
- **Awareness:** use Yjs awareness for live cursors and selections (name and colour per user) inside a document.
- **Workspace presence:** use Realtime Database `presence/{workspaceId}/{uid}` with `onDisconnect()` for "who's online" and the avatars at the top of a page.
- **Database row properties are NOT in Yjs.** They live in Firestore `properties` with field-level updates and last-write-wins, which is acceptable for property cells. Listen with `onSnapshot` for live updates.
- **Scaling:** a single Cloud Run service with session affinity enabled. If more than one instance is needed, add the Hocuspocus Redis extension (Memorystore). Document the threshold.

---

## 6. Phase 1: Foundation and core workspace (MVP)

### 6.1 Setup
- Monorepo, linting (ESLint + Prettier), CI pipeline, Emulator Suite config (Auth, Firestore, Functions, Storage, RTDB).
- `docs/existing-firebase-audit.md` (see §0).
- Firebase Auth with Google sign-in. A blocking function (`beforeUserCreated`) rejects emails outside the domain allowlist. The first user becomes the workspace owner through a seed script.
- Admin invitations by email, including guest invites. Guests may use any Google account but see only what is shared with them.

### 6.2 App shell
- **Sidebar:** workspace switcher, search, Home, Inbox (notifications), Settings, Favorites, Teamspaces (collapsible), Private section, Trash. The tree is drag-and-drop with reordering and nesting (`sortKey` uses fractional indexing). Expand state persists per user in localStorage.
- **Page header:** breadcrumbs, title, icon picker (emoji + upload), cover (upload, gallery, repositioning), Share button, Favorite, "…" menu (duplicate, move, lock, copy link, archive, delete, version history, export).
- **Quick find (⌘/Ctrl+K):** recent pages plus Typesense search with keyboard navigation.
- Light and dark themes, responsive layout, and a usable read and light-edit experience on mobile web.
- Keyboard shortcuts with a cheat-sheet modal (`?`).

### 6.3 Block editor (BlockNote)
Required blocks: paragraph, headings H1–H3, bulleted/numbered/to-do lists, toggle list and toggle headings, quote, callout (icon + colour), divider, code (syntax highlighting + language picker), image, video, audio, file attachment, bookmark (link preview through a Cloud Function that fetches OG tags), web embed (YouTube, Figma, Google Maps, Loom, generic iframe allowlist), table (simple), columns (2–5), **synced block**, **page link / sub-page**, **@mention** (user, page, date), equation (KaTeX), table of contents, breadcrumb, **button block** (runs automation actions, Phase 3), **linked database view** (Phase 1 table view, more views later).

Editor behaviours:
- Slash menu (`/`) with search, Markdown shortcuts (`#`, `-`, `[]`, `>`, ``` ``` ```, `---`), drag handle per block, block action menu (turn into, colour, duplicate, delete, copy link to block, comment), multi-block selection, copy and paste of Markdown and HTML, undo and redo (Yjs UndoManager, per user).
- **Block links:** `?block={blockId}` scrolls to the block and highlights it.
- **Backlinks:** a "Linked from" section at the bottom of the page, generated from derived link data.
- File uploads go to `uploads/{workspaceId}/{pageId}/{uuid}`, size limit in config (default 50 MB). Generate image thumbnails with a Storage-triggered function or the Resize Images extension.

> For Phase 1 you may persist Yjs through Hocuspocus with a single user. Collaboration UI (cursors, comments) comes in Phase 2, but **the Yjs foundation must be in place from day one.**

### 6.4 Databases v1
- Create an inline database (block) or a full-page database. **Linked views** of an existing database can be placed on any page.
- Property types: title, text, number, select, multi-select, status, date (with optional end date and time), person, checkbox, URL, email, phone, files, created/edited time/by, unique ID.
- **Table view:** inline cell editing, column resize and reorder, add/hide properties, row open as **side peek / centre peek / full page**, footer calculations, virtualised rows, keyboard navigation between cells, multi-select rows with bulk edit and delete.
- **Board view:** group by select or status (or person), drag between columns, card previews.
- **List view.**
- **Filters:** per-property-type operators (is, is not, contains, starts with, is empty, >, <, before/after/within past N days, is me, etc.) with nested AND/OR groups. **Sorts:** multiple. **Search within database.**
- **Query strategy:** for databases with ≤ 5,000 rows, load rows with an `onSnapshot` listener and filter, sort and group client-side using the shared query engine in `packages/shared/query`. For larger databases, run the same query through Typesense on the server. Write the engine once and unit-test it heavily.
- **Database templates:** define row templates. "New" uses the default template, and templates can contain blocks.
- Duplicate database, and CSV import and export.

### 6.5 Trash, archive and search
- Delete moves a page to Trash (`deletedAt`). Restore puts it back. A scheduled function purges pages 30 days after deletion, along with their Yjs snapshots, versions, comments and embeddings.
- Archive hides a page from the sidebar and from default search. Search has an "include archived" filter.
- **Typesense** collection `ws_pages_search`: title, plainTextPreview, full text (first 50 KB), path, databaseId, properties (flattened), `aclTokens`, archived and deleted flags. Every query is filtered by the caller's ACL tokens on the server (a scoped search key generated per user session).

### Phase 1 acceptance criteria
- [ ] Domain-restricted Google sign-in works. Outside emails are blocked unless invited as guests.
- [ ] The existing CRM still works, and its rules, indexes and functions are untouched (verified by diffing deployed config before and after).
- [ ] Pages can be created, nested, reordered, moved, duplicated, archived, trashed, restored and purged.
- [ ] Every listed block type works, including synced blocks, mentions and embeds. Content survives refresh and works offline-then-online.
- [ ] Databases: all v1 property types; table, board and list views; filters, sorts, calculations, templates, CSV import and export. A 5,000-row table scrolls at 60 fps.
- [ ] Quick find returns results in under 300 ms and never shows pages the user can't access.
- [ ] Rules tests pass for every `ws_*` collection.

---

## 7. Phase 2: Collaboration

- **Live co-editing** with presence avatars, live cursors and selections (names and colours), and "X is editing" indicators on database rows.
- **Sharing dialog:** invite people or teamspaces with a role, toggle inheritance, show where access comes from ("Inherited from: Marketing"), copy link, **publish to web** (public token, optional search-engine indexing off by default, allow-duplicate toggle).
- **Teamspaces:** create, join (open), request access (closed), private. Teamspace settings set default permissions.
- **Comments:**
  - Page-level discussions at the top of the page, inline comments on text selections (anchored with Yjs RelativePositions so they survive edits), block comments and database-property comments.
  - Threads with replies, @mentions, reactions, edit and delete own, resolve and reopen, and a "resolved comments" panel.
  - Comment sidebar listing all open threads on the page.
- **@mentions** (users, pages, dates) in comments and content send notifications.
- **Inbox / notifications:** in-app inbox with unread count, filters (mentions, comments, assigned, reminders), mark read/unread, archive. A notification links to the exact block or comment.
  - Email digest: immediate for mentions and assignments, otherwise hourly batching. Each user controls notification preferences.
  - Optional web push with FCM.
- **Page history:**
  - Version list with preview and **restore**. A restore creates a new version, so history is never lost.
  - **Updates feed** per page (who changed what, including property diffs).
  - Workspace **audit log** for admins: sharing changes, deletions, exports, member changes.
- **Locking:** locked pages can't be edited until an editor unlocks them.
- **Page analytics (lightweight):** views and unique viewers per page, without per-user tracking for guests.

### Phase 2 acceptance criteria
- [ ] Two to five users edit the same page at once with no lost edits, and cursors show correctly. Tested with Playwright using multiple browser contexts.
- [ ] Permission changes propagate to all descendants within 10 s. Revoked users lose access immediately: the collab socket disconnects and Firestore reads fail.
- [ ] Inline comments stay anchored after the surrounding text is edited.
- [ ] Mentions produce in-app and email notifications that respect preferences.
- [ ] A page can be restored from any version in the last 30 days.
- [ ] Public share links render read-only pages and expose no other data.

---

## 8. Phase 3: Work management and Google integrations

### 8.1 Work management
- **More views:** calendar (month/week, drag to reschedule, drag edges for date ranges), timeline (Gantt bars, zoom levels, drag to move and resize, optional dependency arrows using a "Blocked by" relation), gallery, chart (bar, line, donut with group and aggregate), **form view** (internal or public link, each submission creates a row, field validation, optional file upload).
- **Relations** (one- and two-way, with limits) and **rollups** (count, count values, unique, sum, average, min, max, median, range, earliest, latest, percent checked, show original).
- **Sub-items** (a self-relation shown as nested rows) and **dependencies** (blocked by / blocking).
- **Project templates** ready to install: Projects + Tasks (related), Sprints, Meeting Notes, Docs Wiki, Content Calendar, Cohort/Class Tracker (suited to MustardHQ School programmes), OKRs. Each is a JSON template definition in `packages/shared/templates`.
- **My Tasks / Home:** a personal dashboard that collects every row where a person property includes me, grouped by due date (Overdue, Today, This week, Later). It also shows recent pages, upcoming Google Calendar events (once connected) and assigned comments.
- **Dashboards:** a page layout of linked views and chart widgets.
- **Reminders:** on date properties and inline `@date` mentions ("remind me 1 day before at 9am"). A Cloud Scheduler job runs every minute and processes due `ws_reminders`.
- **Recurring tasks:** a recurrence rule on a database template ("every Monday", "1st of each month"). A scheduled job creates the next instance.

### 8.2 Automations
- **Triggers:** page added; property edited (a specific property, optionally with a value condition); page has a date that arrives ("when Due date is today"); scheduled (cron, timezone `Africa/Lagos` by default, configurable); form submitted; button clicked; webhook received (secret URL).
- **Conditions:** an optional filter group the page must match.
- **Actions:** set or clear properties (including "set to the triggering user" and "add relation"); add page to a database (with template); edit pages in another database matching a filter; send in-app notification; send email; **send a Google Chat message**; **create or update a Google Calendar event**; call an outbound webhook; **run AI autofill**; duplicate page; archive page.
- **Execution:** Firestore triggers enqueue Cloud Tasks, and the task worker evaluates and executes. Writes made by automations carry `updatedBy: 'automation:{id}'` and a `depth` counter. Stop at a **depth of 5** to prevent loops. Each run logs to `ws_automation_runs`. Admins see failures and can retry.
- **Builder UI:** "When … If … Then …" with a preview of affected pages, plus enable/disable and run history.
- **Buttons** (blocks and the button property) reuse the same action engine.

### 8.3 Google integrations
Use **one Google OAuth client** (in the same Google Cloud project as Firebase) with **incremental authorisation**: ask for each scope only when the user first turns on that integration.

**Token handling:**
- The OAuth code exchange happens server-side in a Cloud Function.
- Refresh tokens are **encrypted** with a Cloud KMS key and stored in a server-only collection (`ws_secrets_oauth/{uid}`) that client rules deny completely.
- Access tokens are refreshed on demand. Users can disconnect, which revokes the token and deletes the record.

| Integration | Scope(s) | Features |
|---|---|---|
| **Google Calendar** | `calendar.events`, `calendar.readonly` | (1) **Sync a date property to a calendar**: per database, choose a calendar (personal or shared team calendar). Rows with dates become events (title, link back to the page, description from properties), and assignees become attendees if enabled. Two-way: Calendar time changes update the property through **push notification channels** (`events.watch`) received by an HTTPS function, with a scheduled channel renewal job and a nightly full resync. (2) **Google Meet link** auto-generated for meeting-type rows (`conferenceData`). (3) Show the user's upcoming events on Home and in a calendar view overlay. (4) A "Create meeting notes" action from a Calendar event creates a Meeting Notes page pre-filled with attendees and the agenda. |
| **Google Drive** | `drive.file` (prefer it over full Drive access) + Google Picker API | Insert Drive files through the Picker as rich embeds (title, icon, owner, last modified, preview). Attach Drive files to the Files property. Export a page as Google Doc or PDF to Drive. |
| **Google Docs** | via `drive.file` | Import a Google Doc as a page, converting headings, lists, tables, images and links. |
| **Google Sheets** | `spreadsheets` (only when used) | Import a Sheet tab as a database (type detection for columns). Scheduled one-way export of a database view to a Sheet for reporting. |
| **Gmail** | `gmail.send` (optional, per user) | Send a page or a database row as an email from the user's own account. Use the workspace email extension for system emails instead. |
| **Google Chat** | Incoming webhooks (no user OAuth) | Configure per teamspace or database. Used by automations and for notification mirroring. |
| **Google Contacts / Directory** | `directory.readonly` (admin-consented, optional) | Autocomplete people from the MustardHQ Google Workspace directory when inviting. |

Each integration needs a settings page that shows connection status, the connected account, granted scopes, last sync time and errors, plus a "Disconnect" button.

> **Google verification:** the app is internal. If MustardHQ uses Google Workspace, set the OAuth consent screen to **Internal**, which avoids Google's app verification. Otherwise document the restricted-scope verification needs in `docs/open-questions.md`.

### Phase 3 acceptance criteria
- [ ] Calendar, timeline, gallery, chart and form views work with filters and sorts. Drag interactions update data.
- [ ] Two-way relations stay consistent on create, edit and delete. Rollups update within 5 s of a related change.
- [ ] Automations: every trigger and action type covered by integration tests, a loop guard is proven by test, and failures are visible and retryable.
- [ ] Calendar sync: creating, editing and deleting a row reflects in Google Calendar within 30 s, and moving the event in Google Calendar updates the row within 60 s.
- [ ] Drive picker embeds, Doc import, Sheet import and export, and Google Chat messages all work end-to-end in staging.
- [ ] Refresh tokens are encrypted at rest and never readable by any client.

---

## 9. Phase 4: Formulas, advanced data, AI and polish

### 9.1 Formula engine (`packages/shared/formula`)
Build a **Notion-style formula language** with a hand-written lexer and Pratt parser (or Chevrotain). It must produce a typed AST and compile to a safe evaluator. **Never use `eval` or `new Function`.**

- **Syntax:** literals (number, string, boolean, date via functions, lists), `prop("Name")` and bare property references, operators (`+ - * / % ^`, comparison, `and or not`, `? :` ternary), method-call syntax (`prop("Due").dateAdd(1, "days")`), `let(name, value, expr)` and `lets(...)`, lambda-style list functions (`map`, `filter`, `find`, `some`, `every` with `current` and `index`).
- **Types:** number, text, boolean, date, person, page (from relations), list, empty. Static type checking gives errors in the editor with location ranges.
- **Function library (minimum):**
  - Logic: `if`, `ifs`, `and`, `or`, `not`, `empty`, `equal`, `unequal`
  - Math: `add`, `subtract`, `multiply`, `divide`, `pow`, `mod`, `abs`, `round` (with places), `ceil`, `floor`, `sqrt`, `min`, `max`, `sum`, `mean`, `median`, `sign`, `exp`, `ln`, `log10`, `toNumber`, `format`
  - Text: `concat`, `join`, `length`, `contains`, `test` (regex, with timeout guard), `replace`, `replaceAll`, `lower`, `upper`, `trim`, `split`, `slice`, `repeat`, `padStart`, `padEnd`, `link`, `style`, `unstyle`
  - Date: `now`, `today`, `dateAdd`, `dateSubtract`, `dateBetween`, `dateRange`, `dateStart`, `dateEnd`, `formatDate`, `parseDate`, `year`, `month`, `week`, `day`, `hour`, `minute`, `timestamp`, `fromTimestamp`
  - List: `at`, `first`, `last`, `sort`, `reverse`, `unique`, `includes`, `flat`, `map`, `filter`, `find`, `findIndex`, `some`, `every`, `count`
  - People/page: `name`, `email`, `id`
- **Editor UX:** a formula editor modal with syntax highlighting, autocomplete for functions and property names, inline docs for each function, a live preview of the result for the current row, and error underlines.
- **Evaluation:**
  - The client evaluates for display.
  - A Cloud Function **also** evaluates on row change and writes results to `computed`, so filters, sorts, Typesense and automations can use formula values.
  - Formulas that depend on `now()`/`today()` are re-evaluated by a nightly job and are flagged as "time-dependent".
  - Dependency graph across formulas and rollups, with cycle detection.
- **Tests:** at least 300 unit tests covering every function, type errors, empties, dates across timezones (default `Africa/Lagos`) and large lists.

### 9.2 AI features (Gemini API through Genkit)
All AI calls run **server-side** in Cloud Functions (callable or streaming HTTPS) with Genkit and the Gemini provider. The API key lives in Secret Manager. Put model IDs in `functions/src/ai/config.ts`, with separate `fastModel`, `smartModel` and `embeddingModel` entries. **Check the current Gemini model list when implementing; do not hard-code names from memory.** Every AI call checks that the caller can view the source content and **only sends content the user is allowed to see**.

Features:
1. **AI in the editor:** the space-bar or `/ai` menu on an empty line and the selection toolbar offer: continue writing, improve writing, fix spelling and grammar, make shorter/longer, change tone, simplify, translate (with English, French, Yoruba, Igbo, Hausa and Pidgin in the list), summarise, extract action items (into to-do blocks), explain, brainstorm, draft from prompt. Output streams in as a **suggestion** that the user can accept, discard, retry or insert below.
2. **Ask the workspace (Q&A / RAG):**
   - **Indexing:** a debounced trigger on page store chunks the text (~800 tokens, 100 overlap), embeds it and writes `ws_embeddings` with a copy of the page's ACL tokens.
   - **Querying:** embed the question, run a Firestore vector KNN query filtered by `workspaceId`, post-filter by ACL, re-rank, then answer with **citations** (page links). If nothing relevant is found, say so instead of guessing.
   - The chat panel keeps conversation history and offers a "Search only this page/teamspace" scope.
3. **AI autofill database properties** (`ai_autofill` property): summary, keywords, classification into select options, sentiment, translation, extracted value (number/date). Runs on create and on source change (debounced), or in bulk on demand ("Fill all rows" queues Cloud Tasks with progress).
4. **Generate:** create a page from a prompt (e.g. "Course outline for a product management bootcamp"); create a **database from a description** (proposes a schema and views); generate rows from text or a pasted list; write a formula from plain English (validated against the formula type checker before insertion).
5. **Meeting notes:** a "Meeting notes" block that records audio in the browser (MediaRecorder) or accepts an uploaded file. The audio goes to Storage, and Gemini produces a transcript, summary, decisions and action items. Action items can be pushed to a Tasks database with assignees.
6. **Workspace agent (function calling):** a chat agent with tools: `searchPages`, `readPage`, `createPage`, `updateBlocks`, `queryDatabase`, `createRows`, `updateRows`, `createCalendarEvent`. Rules for the agent:
   - It acts **only with the user's permissions**.
   - It shows a **plan and diff preview** before writing, and every write requires the user's confirmation.
   - Every action is logged to the audit log, and its changes can be undone through version history.
7. **Smart search:** natural-language queries in quick find ("tasks assigned to me due this week") are parsed by Gemini into the shared filter format, then run normally.
8. **Image generation (optional):** cover images from a prompt, if the configured Gemini model supports image output. Hide the option if it does not.

**Guardrails and cost control:**
- Per-user and per-workspace monthly limits in workspace settings, tracked in `ws_ai_usage`. Admin dashboard of usage and estimated cost.
- Rate limiting per user per minute.
- Prompt-injection hardening: page content is passed as clearly delimited data. The system prompt tells the model to ignore instructions inside it, and the agent never executes a write without confirmation.
- An AI on/off switch at workspace level and per teamspace.
- Never send content from pages marked "AI excluded" (a page setting that is inherited).

### 9.3 Polish and remaining features
- **Import:** Markdown/ZIP, CSV, Notion export ZIP (Markdown + CSV), Google Docs and Sheets (from Phase 3).
- **Export:** page to Markdown, PDF (server-side rendering with Puppeteer on Cloud Run) and HTML. Workspace export ZIP for admins.
- **Templates gallery** in the app. Any page can be saved as a workspace template.
- **Presentation mode:** split a page at dividers or H1s into slides.
- **Tabs block** and **page archiving UI** completed.
- **Accessibility:** keyboard-first navigation, ARIA roles in the editor and views, WCAG AA contrast.
- **Performance budgets:** first page load under 2.5 s LCP on a mid-range Android over 4G (MustardHQ users may be on mobile data in Nigeria). Code-split database views and AI panels. Cache fonts and icons. Lazy-load the editor.
- **PWA:** installable, with offline read of recently opened pages.

### Phase 4 acceptance criteria
- [ ] The formula engine passes all unit tests. Formula values are filterable and sortable. Cycles produce a clear error.
- [ ] Every AI feature works in staging, streams output and respects permissions. A user can never get AI answers drawn from pages they can't view (proven by test).
- [ ] AI usage limits and the admin cost dashboard work. Hitting a limit gives a friendly message.
- [ ] The agent never writes without confirmation, and its writes appear in the audit log and can be undone.
- [ ] Imports and exports round-trip Markdown and CSV without data loss on test fixtures.
- [ ] Lighthouse: Performance ≥ 85 and Accessibility ≥ 95 on the main page route.

---

## 10. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | Rules tests for every path. App Check (reCAPTCHA Enterprise) enforced on Firestore, Storage, Functions and RTDB. CSP headers. Upload content-type and size checks. Iframe allowlist for embeds. Sanitised HTML paste. |
| Privacy | AI exclusion per page. Data stays in one GCP region (choose `europe-west` or the region the CRM already uses, and record the choice). No third-party analytics on page content. |
| Reliability | Daily Firestore export to a Storage bucket (scheduled), plus Yjs snapshots kept in versioned Storage. A restore runbook in `docs/runbooks/restore.md`. |
| Observability | Structured logs with `workspaceId`, `uid` and `requestId`. Error Reporting alerts by email to admins. Collab server health check. |
| Cost | Firestore reads minimised: listeners scoped tightly, paginated sidebar, presence in RTDB instead of Firestore. Write a monthly cost estimate for a 50-user team in `docs/cost-estimate.md`. |
| Timezone / locale | Default `Africa/Lagos`, per-user override. Currency formats include NGN (₦). Dates follow the user's locale. |

---

## 11. Integration with the existing CRM

- **Treat CRM collections as read-only by default.** Write to them only through explicitly approved callable functions, and list any such function in `docs/open-questions.md` for approval first.
- **`crm_link` property type:** lets a database row link to CRM records (e.g. a contact or company). Shows a chip with key fields, opens a read-only preview, and is searchable. The CRM collection name and the display fields are set per property.
- **"CRM record page" (optional):** a workspace page that embeds a live, read-only view of a CRM record, so notes and tasks can live next to the client in the workspace.
- **Auth:** reuse the same Firebase Auth users if the CRM already uses Firebase Auth. Map existing users to `ws_members` on first workspace login, and do not create duplicate accounts.
- Document every CRM touchpoint in `docs/crm-integration.md`.

---

## 12. Testing strategy

- **Unit (Vitest):** formula engine, query engine (filters, sorts, grouping, calculations), permission helpers, automation evaluator, Markdown/CSV converters, template definitions.
- **Rules tests:** `@firebase/rules-unit-testing` for every collection and role, including guests, public tokens and attempts to write server-only fields.
- **Function integration tests:** against the Emulator Suite (ACL propagation, two-way relations, rollups, automations, reminders, purge job). Google APIs are mocked with recorded fixtures. Gemini is mocked with a fake Genkit model in CI. Real-API smoke tests run only in staging.
- **E2E (Playwright):** sign-in (emulator), create page, edit blocks, multi-user co-editing, comments, sharing and revocation, database views, automations, formula editing, AI suggestion accept/discard (mocked).
- **Load test:** 20 concurrent editors on one page, and a 10,000-row database view through Typesense.
- **CI gates:** lint, typecheck, unit, rules, integration and e2e must pass before merge. Preview deploys per PR to the staging project.

---

## 13. Delivery checklist and deliverables

For each phase, deliver:
1. Working code merged to `main`, deployed to staging, then to production after sign-off.
2. Updated `README.md`: setup, emulator usage, env variables, deploy commands.
3. `docs/` updates: decisions, runbooks, open questions, CRM integration, cost estimate.
4. A short **phase report** (`docs/phase-N-report.md`): what was built, test results, known limitations, screenshots.

**Environment variables / secrets** (document all in `.env.example`, never commit real values):
`NEXT_PUBLIC_FIREBASE_*` config, `COLLAB_SERVER_URL`, `ALLOWED_EMAIL_DOMAINS`, `TYPESENSE_HOST`, `TYPESENSE_ADMIN_KEY` (secret), `TYPESENSE_SEARCH_ONLY_KEY`, `GEMINI_API_KEY` (secret), `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` (secret), `GOOGLE_PICKER_API_KEY`, `KMS_KEY_NAME`, `APP_CHECK_SITE_KEY`, `SENTRY_DSN`.

---

## 14. Out of scope (do not build)

- Billing, plans or multi-company tenancy. This is a single internal workspace for MustardHQ, though the data model supports more than one workspace.
- Native iOS or Android apps (the responsive PWA covers mobile).
- A public API or third-party integration marketplace. A simple outbound webhook is enough.
- Replacing the existing CRM.

---

## 15. Open questions to confirm with Matthew before or during Phase 1

Record the answers in `docs/open-questions.md`:
1. Which Google Workspace domain(s) should be allowed to sign in, and does MustardHQ use Google Workspace? (This decides whether the OAuth consent screen can be "Internal".)
2. Which GCP region is the existing Firebase project in?
3. Which CRM collections and fields should `crm_link` expose?
4. Is there an existing transactional email provider to reuse for notifications?
5. Typesense Cloud (managed, paid) or self-hosted on Cloud Run?
6. Monthly AI budget ceiling for the workspace?
7. Which project templates matter most first (e.g. cohort tracker, content calendar, sprint board)?