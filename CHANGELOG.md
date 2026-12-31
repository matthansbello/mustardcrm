# Changelog

## Unreleased: Mustard Workspace, Phase 4 (formulas, AI and polish)

### Added
- **Formulas:**
  - an editor with highlighting, suggestions, function docs, a live preview and error underlines;
  - formula values work in filters, sorts, search, totals, CSV and automations;
  - circular references show a clear error;
  - a nightly refresh for formulas that use `now()` or `today()`.
- **AI** (Gemini through Genkit; off until an admin turns it on):
  - **In the editor:** writing help (continue, improve, fix spelling, shorter or longer, tone, simplify, translate into languages including Yoruba, Igbo, Hausa and Pidgin, summarise, action items, explain, brainstorm, draft) as suggestions you accept or discard.
  - **Generate:** pages, databases from a description, rows from text, and formulas from plain English.
  - **AI autofill properties** and "Fill all rows".
  - **Search with AI** in quick find.
  - **Ask the workspace** (⌘J): answers with citations, using only pages you can view.
  - **A workspace agent** that proposes changes and runs each one only after you confirm. Every change it makes can be undone and is in the audit log.
  - **Meeting notes:** record or upload audio and get a transcript, summary, decisions and action items.
  - **Settings → AI:** on/off switch, limits and a usage dashboard with estimated cost. Teamspaces have their own AI switch, and pages can be "Excluded from AI" (pages below them inherit it).
- **Import and export:**
  - import Markdown, ZIPs of Markdown and Notion export ZIPs;
  - export pages to Markdown, HTML or print-to-PDF;
  - workspace export ZIP for admins.
- **Save as template**, **presentation mode**, a **tabs block** and an **Archived** list.
- **CRM record links:** a column linking rows to contacts, companies or deals, which follows the CRM's contact visibility.
- **Offline reading:** recent pages work without a connection, and the workspace installs as an app.
- New workspace functions:
  - `wsFormulasOnDatabaseUpdated`, `wsFormulasNightly`;
  - `wsAiAutofillOnRowWritten`, `wsAiJobsOnWritten`, `wsAiJobsSweep`;
  - `wsAiIndexOnPageWritten`, `wsAiIndexOnTeamspaceUpdated`, `wsAiIndexWorker`.

### Changed
- **Accessibility:**
  - brand blue `#3b82f6` → `#2e70e3` and lighter faint text, for WCAG AA contrast (the CRM uses the same colours);
  - visible focus outlines and keyboard support in the sidebar, menus, dialogs, tables and boards.
- **Speed:** the page view's first download is about half the size, because views, the editor and dialogs load when first used.
- **Sign-out** now also clears the workspace's saved page caches on the device.
- **Firestore:** rules for the AI collections (chats, jobs, embeddings, index queue, agent actions, exports) and three new indexes (two vector indexes and one for chats). Page `aiExcluded` and workspace templates are server-only.

## Unreleased: Mustard Workspace, Phase 3 (work management and Google)

### Added
- **Views:** calendar (month/week, drag to reschedule and resize), timeline (zoom, drag, dependency arrows), gallery, chart (bar, line, donut) and form (internal, or a public link; each submission creates a row).
- **Relations and rollups:** one- and two-way relations with an optional limit of one page; rollups with count, count values, unique, sum, average, min, max, median, range, earliest, latest, percent checked, percent complete and show original. Rollups filter, sort, group and chart like normal properties.
- **Sub-items** (nested rows in tables) and **dependencies** (Blocked by / Blocking), switched on from a database's More menu.
- **Row templates:** "New ▾" menu, a default template, and repeats ("every Monday at 10:00").
- **Project templates:** Projects & Tasks, Sprints, Meeting Notes, Docs Wiki, Content Calendar, Cohort & Class Tracker and OKRs, from Home or the sidebar.
- **My Tasks** on Home (Overdue, Today, Next 7 days, Later, No due date), plus upcoming Google Calendar events.
- **Reminders** on date properties, sent to the inbox.
- **Dashboards:** a database block remembers which view it shows, so a page of linked views works as a dashboard.
- **Automations:** "When … If … Then …" with 7 triggers and 11 actions, run history, retry, and a loop guard at depth 5. **Buttons** as a property and as a page block.
- **Google:** per-member connection, Calendar sync for date properties, Drive embeds and attachments, Docs and Sheets import, Sheets export, send a page by Gmail, directory search, Google Chat webhooks.
- **Admin:** Settings → Maintenance → Rebuild My Tasks (fills My Tasks on rows from before Phase 3).
- New workspace functions: `wsOnRowWritten`, `wsFireReminders`, `wsRunRecurrences`, the `wsAutomations*` functions and the Google Calendar and Sheets functions.

### Changed
- Firestore: Phase 3 rules (reminders, automations, integrations, chat webhooks; a client can't mint a public form link) and four new indexes.
- Rows created by forms, automations and repeats show a label instead of "Unknown".

## Unreleased: access, contacts and security (2026-12-30)

Deploy in the order given in `docs/runbooks/security-rollout.md`: back-fill contacts before the new rules go live.

### Changed
- **Docs & Workspace is the primary app** (ADR-019). `/`, sign-in, accepting an invitation and the home-screen app open it. The CRM sidebar leads with it, and the workspace links back to the CRM.
- **Joining is invite-only** (ADR-020). A first sign-in needs an invitation for a verified email. Anyone else is refused and their empty account is deleted. Only admins and managers invite, and managers can't grant admin.
- **Contacts are per-person** (ADR-021):
  - Each contact is visible to its owner, the teammates it's shared with, and admins.
  - A "Who can see this contact" panel shares, unshares and transfers ownership.
  - Duplicate checks and imports still catch other people's contacts, without revealing them.
  - Sequences only email contacts their sender can see.
- **Deactivating a teammate** now runs on the server: their contacts and deals move to someone else, their sessions end, and their workspace access is suspended at once.

### Security
- **CRM fixes:**
  - invite role escalation;
  - invites claimed by unverified emails;
  - sequences pointed at other people's mailboxes;
  - a rules-v2 wildcard that bypassed contact and sequence checks;
  - the unauthenticated Gmail webhook;
  - timing-unsafe secret checks;
  - forged open and click tracking, and the click open redirect;
  - OAuth CSRF on mailbox connect;
  - the open redirect after sign-in;
  - Storage access for deactivated members, and import file types;
  - import path traversal;
  - email events readable by everyone;
  - added security headers.
- **Workspace fixes:**
  - published pages exposed restricted sub-pages and private references;
  - CRM deactivation didn't end workspace access (new `wsOnCrmUserWritten` trigger);
  - live-editing sockets kept stale access;
  - editors could move pages and gain full access;
  - teamspace default-role changes re-shared restricted pages;
  - edits could hide their author;
  - Trash showed titles of hidden pages;
  - CSV formula injection;
  - unbounded content saves;
  - actions under trashed, archived or locked pages;
  - guests listed in General.
- The full list is in `docs/phase-2-report.md`.

### Added
- `scripts/backfill-contact-visibility.mjs`, `docs/runbooks/security-rollout.md`, ADR-019 to ADR-021, `docs/phase-2-report.md`.
- Firestore rules tests: 165 in all (invites, per-person contacts, sequences, email events, import jobs, edit authorship).
- Index: `contacts (visibleTo CONTAINS, createdAt DESC)`.

## Unreleased: Mustard Workspace, Phase 2 (collaboration)

### Added
- **Comments:**
  - inline comments on text (BlockNote threads, anchored in the Yjs document);
  - page discussions and comments on database-row properties;
  - replies, reactions, resolve/reopen, delete; a comments panel with open and resolved filters (⌘⇧C).
- **Inbox** (`/w/{id}/inbox`) with an unread count in the sidebar, filters (mentions, comments, assigned, reminders, archived), mark read/unread and archive. Each notification links to the exact comment or block.
- **Notifications:** mentions, replies, comments, assignments (person properties), shares and teamspace access requests. Email is immediate for mentions, assignments and access requests, otherwise an hourly digest. Preferences live in Settings. Email is off until `WS_EMAIL_ENABLED=true`.
- **Presence:** avatars of who else is on a page, and "X is editing" markers on database rows.
- **Live co-editing** with cursors through the optional Hocuspocus server in `collab/`, enabled by `NEXT_PUBLIC_COLLAB_URL`.
- **Version history:** automatic every 10 minutes of editing, named versions, preview and restore (restore saves the current state first). Older versions are thinned daily.
- **Updates feed** per page (edits, renames, property changes with before and after), **audit log** for admins in Settings, and **page analytics** (views, unique viewers).
- **Sharing:** "Inherited from …" in the Share dialog, and **publish to web** (`/share/{token}`, read-only, not indexed, databases hidden, optional duplicate).
- **Teamspaces** (`/w/{id}/teamspaces`): create, join open ones, request access to closed ones, private ones; owners manage members, owners and default page access.
- **Functions** (`functions-workspace`, now bundled with esbuild):
  - `wsOnPageUpdated`: renames and property changes go to the Updates feed; new assignees are notified.
  - `wsEmailDigest` (hourly).
  - `wsThinVersions` (daily).
  - `wsPurgeTrash` now also deletes comments, versions, activity and stats.
- **Shared server core** `lib/workspace/core` (used by the API, the collab server and functions).
- **Formula engine** `lib/workspace/shared/formula` (Phase 4 groundwork; not wired to the UI yet), with 916 tests.
- **Tests:** 39 new Firestore rules tests (151 in all) and property-diff unit tests (1,153 unit tests in all).
- **Docs:** ADR-011 to ADR-018, `docs/runbooks/collab-server.md`, `docs/phase-2-report.md`.

### Changed
- **Teamspace rule:** private teamspaces are readable only by their members and admins. The client now lists teamspaces with rule-provable queries, and the sidebar shows only teamspaces you belong to.
- **Comment mark:** every editor registers it, so read-only views can't drop commented text.

## Unreleased: Mustard Workspace, Phase 1

### Added
- **Mustard Workspace** at `/w/{workspaceId}`: pages, a nested page tree, the BlockNote editor with Yjs content, databases (table, board and list views) and sharing. See `docs/phase-1-report.md`.
- **Server routes** `app/api/ws/*`:
  - bootstrap;
  - page create and actions (move, duplicate, trash, restore, archive, purge, permissions);
  - content save and load;
  - bulk row creation, search, backlinks and trash.
- **Rules and indexes.** Firestore rules for the `ws_*` collections, Storage rules for `uploads/`, `ydocs/` and `versions/`, and composite indexes for `ws_pages` and `ws_recents`. All are added after the CRM's.
- **Functions.** A separate Functions codebase, `workspace` (`functions-workspace/`), with `wsPurgeTrash`, a daily purge of anything trashed over 30 days ago.
- **Tests.** Query engine unit tests (`npm test`) and rules tests (`npm run test:rules`).
- **Docs.** `docs/`: Firebase audit, decisions (ADRs), open questions, CRM integration, phase 1 report.

### Changed (CRM)
- The CRM sidebar has a **Docs & wiki** link to the workspace.
- `proxy.ts` also gates `/workspace` and `/w/*`.

### Dependencies
- `@blocknote/core`, `@blocknote/react`, `@blocknote/mantine`, `@mantine/core`, `@mantine/hooks`;
- `yjs`, `y-indexeddb`, `y-protocols`, `y-prosemirror`;
- `@dnd-kit/*`, `@tanstack/react-virtual`, `fractional-indexing`, `zod`, `server-only`;
- dev: `vitest`.
