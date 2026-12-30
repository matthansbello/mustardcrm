# Architecture decisions: Mustard Workspace

Short ADRs. Each one records where the build differs from, or fills a gap in, `notionprd.md`, and why. Status: **Accepted** unless marked otherwise.

---

## ADR-001: Build inside the existing Next.js app, not a monorepo

**Context.** §2 of the PRD describes a monorepo (`apps/web`, `apps/collab`, `packages/shared`, `functions`). The CRM is a single Next.js 16 app on Netlify, sharing a Firebase project with the workspace.

**Decision.** The workspace lives in the same app:
- routes under `app/(workspace)` (`/w/{workspaceId}/…`) and `app/api/ws/*`;
- UI under `components/workspace`;
- code in `lib/workspace/{shared,server,client}`.

`lib/workspace/shared` stands in for `packages/shared`. It is pure TypeScript with no React or Firebase imports, so the collab server and Functions can reuse it later.

**Why.**
- Auth stays shared, with no cross-domain session handling.
- The brand, the UI kit and AuthGuard are reused as they are.
- There is one deploy pipeline.

The cost is a bigger app bundle. The workspace's heavy dependencies (BlockNote, Mantine, dnd-kit) are only imported by `/w/*` routes, so the CRM's pages don't load them.

**Revisit when** the collab server (Phase 2) needs code shared through a package. Moving `lib/workspace/shared` into `packages/shared` is then a mechanical change.

## ADR-002: Cloud Functions in a separate codebase

The workspace functions live in `functions-workspace/`, codebase `workspace` in `firebase.json`, as §0 requires. Deploying with `--only functions:workspace` can't touch CRM functions.

Collection names are duplicated there from `lib/workspace/shared/config.ts`, with a comment to keep them in sync, because that package can't import the app's `@/` paths.

## ADR-003: One workspace, the CRM's organization, membership mirrored from the CRM

**Decision.**
- **Workspace id.** It is the CRM's shared organization id (`MUSTARD_WORKSPACE_ID`, default `org_mustard`).
- **Membership.** On first visit, `/api/ws/bootstrap` reads `organizations/{orgId}/users/{uid}` and creates or refreshes `ws_members/{ws}_{uid}`. CRM `admin` becomes workspace `admin`; any other CRM role becomes `member`.
- **Owner.** The first CRM admin to open the workspace becomes `ownerId`.
- **Suspension.** A CRM user who is `inactive` is suspended in the workspace.
- **Default teamspace.** A `General` teamspace (`{ws}_general`) is created on bootstrap.

**Why.** §11 says to reuse the CRM's Firebase Auth users and map them on first login without duplicate accounts. The CRM is already a single shared organization.

**Consequence.** Invitations and guests (§6.1) are **not built**. People are added through the CRM's Team page. See open question Q1.

## ADR-004: Flattened ACL arrays plus principal tokens

**Decision.**
- **Stored fields.** Each page stores the computed `acl` (owners, editors, commenters, viewers), plus two flattened arrays: `aclReaders`, everyone with at least view access, and `aclWriters`, owners and editors.
- **Principals.** An entry is a uid, or a group token: `ws:{workspaceId}:member` or `ts:{teamspaceId}`. Each member document stores the caller's own `principals`.
- **Rules.** A user can read a page when `aclReaders.hasAny(member.principals)`, and can edit it when the same holds for `aclWriters`.
- **Client queries.** Each query uses `aclReaders array-contains <one principal>`, one listener per principal, so the rules can prove every query.
- **Writes.** Only the server, using the Admin SDK in route handlers, writes `acl*`, `ancestorIds`, permissions, moves, trash and purge. Clients may update only `title`, `icon`, `cover`, `properties`, `sortKey` and `locked`, plus the stamps. `firestore.rules` enforces this.

**Why.**
- Rules can't walk the page tree, so inheritance has to be computed in advance.
- Group tokens mean a teamspace membership change updates one member document, not every page.

## ADR-005: Page content as Yjs, saved through a route handler (Hocuspocus deferred)

**Context.** §5 and §6.3 ask for Yjs from day one and allow Hocuspocus with a single user in Phase 1.

**Decision.**
- **Client.** Each page's content is a `Y.Doc` (fragment `blocks`), kept offline in IndexedDB (`y-indexeddb`, `mustard-ws:{pageId}`).
- **Saving.** The client sends Yjs updates with a debounced `PUT /api/ws/pages/{id}/content`: 1.5 s debounce, 8 s maximum wait.
- **Server merge.** The server merges each update into Storage `ydocs/{pageId}/snapshot.bin` under an `ifGenerationMatch` precondition, retrying when two saves race. It returns the merged state.
- **Derived data.** The server also derives `plainTextPreview`, `linkedPageIds` (for backlinks) and `mentionedUserIds`.
- **Other people's edits.** When someone else saves (`lastEditedAt` changes), open editors pull and merge the new state.

**Why.**
- There is no extra service to run on Cloud Run before Phase 2.
- Yjs merges are commutative, so concurrent saves never lose edits.
- The storage format is the one Hocuspocus will use, so Phase 2 can switch the transport without migrating any content.

**Limits.** There are no live cursors, and other people's changes show up on their next save, not keystroke by keystroke. Phase 2 adds both when the collab server is configured (ADR-011); this route stays as the fallback.

## ADR-006: Search over titles and previews until Typesense is decided

**Decision.** `GET /api/ws/search` lists the pages the caller can read, using the Admin SDK with the same principal queries. It ranks title matches, then matches in `plainTextPreview`, caching the list per server instance for 20 s.

**Why.** Typesense hosting is open question Q5. Because results are filtered by ACL on the server, quick find never shows pages the user can't open.

**Limit.** Full-text search only covers the first 500 characters of each page.

## ADR-007: Dark theme only

The CRM ships one theme: flat and dark (`app/globals.css` tokens). The workspace uses the same tokens and the BlockNote theme `MUSTARD_THEME`, so the two products look like one. A light theme (§6.2) is deferred until the CRM gets one, so the two don't drift apart.

## ADR-008: Timestamps are ISO strings

Workspace documents store times as ISO-8601 strings, not Firestore `Timestamp`s.

**Why.**
- The values are identical on the client, the server and in the rules (`request.time` isn't needed).
- They sort lexically.
- They pass through the shared query engine without conversion.

## ADR-009: Databases query on the client up to 5,000 rows

`useRows` listens to a database's rows (`databaseId`, not trashed, `aclReaders array-contains` a principal). The shared engine in `lib/workspace/shared/query` handles search, filter, sort, group and footer calculations, with 230 unit tests. Tables render a virtual window once they pass 100 rows. Server-side querying for larger databases waits on Typesense (Q5).

## ADR-010: Uploaded files use token download URLs

Files in pages are uploaded to `uploads/{ws}/{pageId}/{uuid}-{name}`. Storage rules check page access, size (≤ 50 MB) and an allow-list of content types; HTML, SVG and JS are refused. Blocks store the Firebase download URL, so images render in `<img>` without a signed-URL round trip.

**Trade-off.** Anyone holding a URL can fetch that file until the token is revoked. Phase 2 can move to short-lived signed URLs if this matters.

---

# Phase 2

## ADR-011: Live co-editing through Hocuspocus on Cloud Run, optional per deployment

**Decision.**
- **Server.** `collab/` is a Hocuspocus v4 server for Cloud Run.
  - **Auth.** It verifies the Firebase ID token (revocation checked) on connect and loads the page and the member.
  - **Access.** It allows the connection only with view access. The connection is read-only unless the user can edit and the page isn't trashed, archived or locked.
  - **Revocation.** While a document is open, a Firestore listener on the page re-checks everyone connected. Anyone who lost access is disconnected with close code `4403`, and read-only flags update when the page is locked.
- **Storage.** Content persists to the same Storage snapshot as ADR-005 (merge under `ifGenerationMatch`): 2 s debounce, 10 s maximum. Derived fields, versions, activity and mention notifications run through `lib/workspace/core/afterSave.ts`, the same code the save route uses.
- **Client.** The client connects when `NEXT_PUBLIC_COLLAB_URL` is set. Live cursors and selections use Yjs awareness, with each member's name and a colour. Without the variable, the Phase 1 route saving (ADR-005) is used unchanged. If the socket can't connect within 4 s, the page falls back to the route.

**Why optional.** It is a new paid service, still waiting on approval (B2). The app works fully without it; only real-time typing and cursors depend on it.

## ADR-012: A framework-free server core shared by routes, the collab server and functions

`lib/workspace/core/` holds the server logic that more than one runtime needs:
- `snapshot.ts`: read and merge Yjs snapshots;
- `derive.ts`: previews, links and mentions;
- `records.ts`: notifications, the Updates feed, the audit log and versions;
- `afterSave.ts`;
- `purge.ts`: delete a page tree with everything attached to it.

It uses relative imports and Admin SDK types only. `collab/` and `functions-workspace/` bundle it with esbuild, so there is one implementation of each rule, not three copies drifting apart.

## ADR-013: Presence as a Firestore heartbeat, not Realtime Database

The project has no Realtime Database instance.
- **Heartbeat.** Each tab writes `ws_presence/{ws}_{uid}` with `{pageId, editing, at}`: on change, and every 45 s while visible. Entries older than 120 s count as offline.
- **Rules.** People can write only their own document, with exactly those fields.
- **Uses.** This powers the avatars at the top of a page and the "X is editing" markers on database rows.
- **Cursors** come from Hocuspocus awareness, not Firestore.

**Cost.** For about 50 people this is a few thousand writes a day.

## ADR-014: Comments through BlockNote's ThreadStore, stored in Firestore, written by the server

- **Inline comments.** Inline threads use BlockNote's comments extension. The anchor is a `comment` mark in the Yjs document, so it moves with the text as it is edited.
- **Storage and writes.** `FirestoreThreadStore` reads `ws_comment_threads` and `ws_comments` live, and sends every write through `POST /api/ws/comments`. The server checks comment access, authorship and editor rights, and sends notifications. Clients can't write either collection.
- **Other kinds.** Page discussions (`kind: 'page'`) and property comments on database rows (`kind: 'property'`) use the same collections and are shown in the comments panel.

**Data-loss guard.** The `comment` mark is registered in **every** editor: viewers, version previews and published pages included (`CommentMarkOnly`). Without it, y-prosemirror deletes text that carries an unknown mark from the Yjs document as it loads. That deletion could then sync back from a viewer's offline cache.

## ADR-015: Email through the "Trigger Email from Firestore" extension, off by default

- **Queue.** Notification emails are queued in `ws_mail` in the extension's format (`{to, message: {subject, text, html}}`). Nothing is sent unless `WS_EMAIL_ENABLED=true` and the extension is installed (Q4).
- **Timing.** Mentions, assignments and access requests are emailed right away. Everything else goes into an hourly digest (`wsEmailDigest`) of unread notifications.
- **Preferences.** People choose immediate and digest email, and mute types, in Settings. All text in emails is HTML-escaped.
- **Not built.** Web push through FCM (optional in §7) needs a service worker, VAPID keys and token storage (B8).

## ADR-016: Publish to web via a secret token, served only by the server

- **Turning it on.** Publishing gives a page `publicShare = {enabled, token, allowDuplicate, indexable: false}`. The token is a 32-character random id. It stays the same if the page is unpublished and published again, so old links work again (see the security notes in `docs/phase-2-report.md`).
- **Serving.** `/share/{token}` renders read-only from `GET /api/share/{token}` (metadata) and `/content` (Yjs). The server returns only the published page and its non-trashed descendants: no ACLs, member data or other page ids. Responses carry `X-Robots-Tag: noindex`.
- **What's hidden.** Database blocks render as "not shown on published pages", and people mentions show only their label.
- **Duplicate** needs sign-in and `allowDuplicate`, and copies into the person's Private section.

## ADR-017: Versions every 10 minutes of editing, kept 30 days, then one a day

- **Saving.** After a save, a version is written if the last one is over 10 minutes old (`versions/{pageId}/{ts}.bin` plus a `ws_versions` doc). Editors can also save a named version.
- **Restoring.** Restore first saves the current state as "Before restore", then replaces the document through the editor. The change is therefore collaborative, can be undone, and is logged in the Updates feed. History is never lost.
- **Thinning.** `wsThinVersions` keeps every version for 30 days, then the first version of each day per page. Named versions are kept.

## ADR-018: Teamspace visibility enforced by rules, so client queries must be provable

- **Rule.** Private teamspaces are readable only by their members and by workspace admins.
- **Queries.** Firestore checks a query against the rule, not against the data. So members list teamspaces with two queries: `visibility in ['open', 'closed']`, plus `memberIds array-contains me`. Admins list them all.
- **Pitfall.** Don't write the rule as `data.get('visibility', 'open')`: with it, the emulator allowed an unfiltered list that would have returned private teamspaces.
- **Sidebar.** The sidebar shows only the teamspaces you belong to; the rest are under **Teamspaces**.


## ADR-019: Docs & Workspace is the primary app; the CRM is secondary

- **Decision (Matthew, 2026-12-30).** Docs & Workspace is where people land. `/`, sign-in, accepting an invitation, the home-screen app and the end of onboarding all open `/workspace`.
- **Navigation.** The CRM sidebar starts with an "Apps" group linking to Docs & Workspace, above its own "CRM" group. The workspace sidebar has a "Mustard CRM" link, and the workspace menu has "Open Mustard CRM". Guests don't see either link.
- **Unchanged.** CRM routes and data stay where they are. `/dashboard` is still the CRM home.

## ADR-020: Joining is invite-only

- **Decision (Matthew, 2026-12-30).** Nobody joins without an invitation. This replaces "anyone who signs in joins as a rep", and settles open question Q1.
- **Server (`/api/auth/sync`).** A first sign-in needs a pending invite or an invite placeholder for the person's **verified** email, which also sets their role. Anyone in `MUSTARD_ADMIN_EMAILS` may also join. The organization's very first sign-in still creates it, but only for an address in that list when the list is set.
  - Anyone else gets `403 invite_required`, and the empty Firebase Auth account is deleted.
  - An unverified password sign-up gets `403 email_unverified`. The account is kept, so the confirmation link still works, and a new link is sent.
- **Who invites.** Admins and managers. Managers grant rep or manager, and only admins grant admin. The Firestore rules enforce this on `invites`, `invites_index` and invite placeholders. The Team page hides the invite buttons from reps.
- **Workspace.** No change: the workspace already requires an active CRM membership (ADR-003), so invite-only covers both apps.
- **Not built.** Guests who aren't on the CRM team (B1).

## ADR-021: Contacts are visible to their owner, the people they're shared with, and admins

- **Decision (Matthew, 2026-12-30).** Contacts are no longer visible to the whole team. They use per-contact sharing.
- **Model.** Each contact has `visibleTo: string[]`, made of the owner's uid plus everyone it's shared with. Admins see every contact; managers don't get extra visibility.
- **Rules.**
  - **Read:** an admin, or someone listed in `visibleTo`. List queries must filter on `where('visibleTo', 'array-contains', uid)`. The client does this through `contactScope()` in `lib/services/contactAccess.ts`.
  - **Edit details:** anyone who can see the contact.
  - **Change `ownerId` or `visibleTo`, or delete:** the owner or an admin.
  - **Always:** the owner must be in `visibleTo`, and the list holds at most 100 people.
  - **Activity and notes** follow the contact.
- **Server routes, for jobs a browser can no longer do:**
  - `POST /api/crm/contacts/lookup` checks duplicate emails across everyone's contacts. It returns a contact id only when the caller can see that contact.
  - `POST /api/crm/team/deactivate` reassigns a deactivated person's contacts and deals, ends their sessions and suspends their workspace membership.
- **Sending.** Sequences only email contacts their sender can see. Contacts without `visibleTo` still send until they are backfilled.
- **Related data.**
  - `emailEvents` (they include recipient addresses) are admin-only.
  - Deals and companies are still team-wide. A deal holds only a `contactId`; the deal screens show no contact details. Company pages count only the contacts you can see.
- **Migration.** `scripts/backfill-contact-visibility.mjs` sets `visibleTo = [ownerId]` on existing contacts. Run it **before** deploying the rules (see `docs/runbooks/security-rollout.md`). Until then, those contacts are admin-only.
- **Pitfall found while testing.** In rules v2, `match /{sub=**}` also matches the parent document itself. The old subcollection rules under contacts and sequences therefore also applied to the contact and sequence documents, and skipped their checks. Both now match exactly one level (`/{sub}/{subId}`).

## ADR-022: Rollups are computed in the browser; relations are synced by a function

- **Rollups.** The client reads the related databases (same row query and ACL token as any database view) and computes rollups in `applyRollups` (`lib/workspace/shared/relations.ts`). Nothing is stored. A rollup over a database you can't read shows nothing, so a rollup never leaks rows. Rollups of rollups aren't supported. Server-cached values (for formulas, sorting very large databases) wait for Phase 4.
- **Query engine.** `useDatabaseData` returns `querySchema`, in which each rollup is replaced by the definition of its result (number, date, …). Views filter, sort, group and chart on it, so rollups behave like normal properties.
- **Two-way relations.** Creating, pairing, unpairing and deleting go through `POST /api/ws/databases/{id}/schema`, which needs edit access to **both** databases, so a two-way pair is always authorised by someone who can edit both sides. A one-way relation only needs view access to the target.
- **Sync.** `wsOnRowWritten` (functions-workspace) mirrors changes into the paired property. It only syncs when the pairing is mutual (the target property points back at the source database and property), because clients can edit their own database's schema and could otherwise forge a pairing. Writes are idempotent; a limit of 1 replaces the previous page, and that page's own trigger unlinks it on the other side. People who can view the target rows can therefore link them from the source side, as in Notion.
- **Sub-items and dependencies** are two-way self-relations ("Parent item" (limit 1) ↔ "Sub-items", "Blocked by" ↔ "Blocking"), switched on through the same route. Their ids are stored in `database.subItems` / `database.dependencies`, which only the server writes.

## ADR-023: My Tasks, reminders and recurring rows are derived server-side

- **My Tasks.** `wsOnRowWritten` keeps `computed.assigneeIds` (everyone in any person property), `computed.dueAt` (a date property named like "Due", else the first date) and `computed.done` (status in the Complete group, else a "Done" checkbox). `GET /api/ws/my-tasks` queries them with the Admin SDK and filters by `canView`, because client rules can only prove row queries through `aclReaders`. Rows written before Phase 3 are filled by **Settings → Maintenance → Rebuild My Tasks** (admins).
- **Reminders.** A reminder is part of a date value (`{start, reminder: {minutesBefore, atTime?}}`). The trigger turns it into a `ws_reminders` document (one per row and property) for the row's people, or its creator when it has none. `wsFireReminders` runs every minute, claims each due reminder with an update precondition (so overlapping runs never send twice) and notifies through `notify()`, which skips anyone who can't read the page or muted reminders. Inline `@date` reminders in page text are not built yet.
- **Recurring rows.** A row template (`isTemplate`) can carry a `recurrence` rule set through `POST /api/ws/databases/{id}/templates`. `wsRunRecurrences` (every 5 minutes) claims due templates by advancing `nextRunAt`, then creates the row from the template (properties, icon, content), with the due date set to the day it was made for.
- **Execution model.** These run directly in Firestore triggers and scheduled functions, not through Cloud Tasks; they are cheap and idempotent. Automations are the exception (see their ADR).

## ADR-024: Automations run directly in triggers, as their creator and last editor

- **Execution.** Runs are short and bounded, so they execute inside the Firestore triggers (`wsAutomationsOnPageCreated/Updated`) and a per-minute scheduler, not through Cloud Tasks as the PRD suggests. Firestore can deliver an event twice, so each run id comes from the event id and repeats are skipped. The scheduler claims a due automation in a transaction (advancing `nextRunAt`) before running it.
- **Whose access.** Every run re-checks, at run time, both the creator and the last person to edit the automation: both must be active members who can edit the database, and every database or row the actions touch. An editor therefore can't change an admin's automation to reach pages only the admin can.
- **Loop guard.** Automation writes set `updatedBy: automation:{id}` and `automationDepth` = incoming depth + 1 (a person's edit is depth 0). Events at depth 5 are logged as skipped. Two-way relation mirrors carry the depth along.
- **Buttons** run with the clicker's access (edit access to the row or host page). Button blocks allow only notify, add page, email, webhook and Google Chat.
- **Outbound webhooks** are https only, refuse private, loopback, link-local and metadata addresses (checked inside the socket's DNS lookup, so DNS rebinding can't bypass it), time out after 5 s and don't follow redirects. **Inbound webhooks** store only a SHA-256 of the secret, compare in constant time and answer every failure with the same 404.

## ADR-025: Google is connected per member, feature by feature

- Each member connects their own Google account from Settings → Integrations, and each feature asks only for its own scopes (incremental consent). The OAuth code exchange runs in a Next route.
- Refresh tokens are encrypted with Cloud KMS (or AES-GCM with `WS_TOKEN_ENC_KEY`), bound to their document path, and kept in `ws_secrets_oauth/{uid}_google` (server-only). Access tokens stay in server memory. The only token a browser sees is the Picker's short-lived token, limited to `drive.file`.
- Calendar sync settings that matter live server-side (`ws_secrets_integrations/calendarSync_{db}_{prop}`); the flag on the property (which editors can write) is display-only, so a forged flag syncs nothing.
- Chat webhook URLs are stored server-side only and must be `https://chat.googleapis.com/v1/spaces/*/messages`.
