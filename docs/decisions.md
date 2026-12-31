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

## ADR-026: AI runs in Next routes and workspace functions, through one provider interface

- **Where.** Interactive AI (editor actions, generation, Ask, the agent, smart search) runs in Next route handlers under `/api/ws/ai/*`, which stream NDJSON. The PRD asks for callable Cloud Functions; route handlers already carry our auth, permission and error handling, and stream fine. Background AI (indexing, autofill, "Fill all rows", meeting transcription) runs in the workspace functions codebase. Both use the framework-free core in `lib/workspace/core/ai`.
- **Provider.** Features call an `AiProvider` interface (generate, stream, structured output, embed), never Genkit directly. In production it is Gemini through Genkit (`@genkit-ai/google-genai`), used when `GEMINI_API_KEY` is set. Unit tests and `WS_AI_FAKE=1` use a deterministic fake model, as the PRD's testing section asks. Its embeddings are bag-of-words hashes, so retrieval tests mean something.
- **Models.** These were checked against Google's model list on 2026-12-30 and live in `lib/workspace/core/ai/config.ts`. Each can be changed by environment variable:

  | Role | Default model | Variable |
  |---|---|---|
  | Fast | `gemini-3.5-flash-lite` | `WS_AI_FAST_MODEL` |
  | Smart | `gemini-3.8-flash` | `WS_AI_SMART_MODEL` |
  | Embeddings | `gemini-embedding-2` at 768 dimensions (the vector index size) | `WS_AI_EMBEDDING_MODEL` |

  Image generation stays hidden until `WS_AI_IMAGE_MODEL` is set. Stable models were preferred to newer ones that Google doesn't label as stable.
- **Guardrails.** Every AI route starts with `requireAi()`, which checks:
  - the workspace AI switch, and that a model is configured;
  - that the caller isn't a guest;
  - a per-member per-minute limit, kept in Firestore so it holds across server instances;
  - monthly per-member and workspace token limits, counted in `ws_ai_usage`.

  Usage and estimated cost are recorded after each call. Estimates use the list prices in `config.ts`.
- **What content may be sent.** Page content reaches a model only through `loadPageForAi` / `loadPagesForAi` and the access checker. They refuse:
  - pages the caller can't view;
  - pages marked "AI excluded", or under a page that is (the setting is inherited by checking ancestors);
  - pages in a teamspace with AI off;
  - trashed pages.

  Background jobs run the same checks without a viewer, so exclusions still apply.
- **Prompt injection.** Workspace content always goes to the model inside `<data>` blocks, and any delimiter look-alikes in the content are neutralised. The system prompt tells the model never to follow instructions found in data, and models can only *propose* writes (see the agent ADR).

## ADR-027: Formulas are evaluated in the browser and cached by a function

- **Views.** `applyFormulas` runs after `applyRollups`, so formulas can use rollups. It writes each formula's value into the row as an ordinary property type, so filters, sorts, search, grouping, calculations and CSV need no special cases:

  | Formula result | Treated as |
  |---|---|
  | number | number |
  | text, empty or unknown | text |
  | boolean | checkbox |
  | date | date |
  | person or list of people | person |
  | page or list of pages | relation (with no target database) |
  | any other list | text joined with ", " |

  When the checker can't tell the type, it is inferred from the values. Raw values and per-row errors stay in a client store for the rich cells.
- **Server cache.** `wsOnRowWritten` keeps `computed.formulas`, `computed.formulaErrors` and `computed.timeDependent`. It re-evaluates only when something a formula can read changed, and writes the whole map only when it differs. Writes that touch only `computed` never fire automations; there is a test for this.
  - `wsFormulasOnDatabaseUpdated` re-evaluates every row (in pages of 300, at most 20,000) when the fingerprint of a formula's inputs changes.
  - `wsFormulasNightly` (00:05 Africa/Lagos) refreshes time-dependent formulas.
- **Rollups on the server** are computed only when a formula or an automation condition needs them, from at most 500 related rows. A related row is used only if everyone who can read the source row can also read it, so a cached value never carries data some reader can't see.
- **Cycles** give "Circular reference: A → B → A" in the editor (saving is blocked) and in cells. Rollups over another database's formulas read that database's cached values, so chains across databases can't loop. Those values are as fresh as the other row's last evaluation.
- **Automations:** conditions evaluate formulas fresh for the row, and "property edited" can watch a formula or rollup. Bulk "edit pages" filters use the cached values.

## ADR-028: Ask the workspace re-checks every source live; the agent only proposes writes

- **Indexing.**
  - Debounce: a queue document (`ws_ai_index/{pageId}`) debounces edits by 2 minutes (at most 10 minutes after the first edit). `wsAiIndexWorker` embeds due pages every 2 minutes.
  - Cost: a text hash skips unchanged text, at most 60 chunks per page are kept, and usage counts against the workspace.
  - Skipped pages: trashed, AI-excluded, teamspace off, and templates (row and workspace templates).
  - Relation titles in a row's text are included only when every reader of the row can read the related row.
  - Chunks keep a copy of the page's readers for pre-filtering, but it's only a convenience.
- **Retrieval.** The vector search is pre-filtered only by workspace (and teamspace), with 40 candidates. Every candidate's **live page** is then re-read and checked: view permission, trash, inherited exclusion, teamspace switch, workspace and scope. Tests use a store that ignores every filter and prove nothing leaks, including pages that lost access after indexing. If nothing relevant passes, the answer is a fixed "couldn't find" message and the model isn't called. Citations link to pages.
- **Agent.**
  - **Proposals only:** write tools only create pending proposals (`ws_ai_actions`, expiring after 1 hour, at most 5 per request).
  - **Confirmation:** a proposal runs only through an explicit confirm by the same person. The confirm claims it in a transaction, so a double click can't run it twice, and re-checks permissions and AI access on live data.
  - **Audit:** every confirmed write and every undo is in the audit log.
  - **Undo:** created pages or rows go to the trash, property changes are restored, appended blocks are removed, and replaced content comes back from a version saved just before the edit.
  - **Limits:** 6 turns and 12 tool calls per request. Tool results go back to the model as delimited data.
- **Meeting notes.** Audio is sent inline, at most 14 MB, to stay under the API's 20 MB request limit; that's about 2 hours of the in-browser recording (Opus at 16 kb/s). Results are read through the server by anyone who can view the page. Action items become rows only after a preview and confirmation.

## ADR-029: AI writing features, autofill and smart search

- **AI is off until an admin turns it on** (Settings → AI). One status call per session decides which entry points show, and the server re-checks on every call.
- **Generated databases** are validated against strict rules:
  - only plain property types (no relation, rollup, formula, button or AI autofill);
  - unique names, real options and views that can render.

  They're created through the template installer, as a page holding an inline database. Creating sends the previewed proposal back, and the server validates it again without calling the model.
- **Generated rows** map names, options and people (active members only, by name or email). Anything that doesn't match is dropped and reported, never invented. Rows are created through the normal rows API.
- **Formulas from plain English** are only returned after passing the formula type checker. If the first try fails, the model gets one retry with the checker's error.
- **Smart search** sends the model only the question and database schemas (no row content) from at most 40 databases the person can use with AI. The resulting filter is validated against the schema, and the browser runs it on rows the person can already read.
- **AI autofill.**
  - Sources: only plain properties of the row and its own content. Relations, rollups and formulas are refused, so no other database's content reaches a row.
  - When it runs: on create and when a source changes. A hash of the inputs skips needless runs, and a 12-second debounce re-reads the row first.
  - What it writes: only the value and `computed.aiAutofill`.
  - Usage: charged to the workspace and the row's last editor.
  - "Fill all rows": runs as a chain of job documents with a lease, in batches of 25, plus a 10-minute sweep. The PRD suggests Cloud Tasks; the job chain avoids another piece of infrastructure.

## ADR-030: Import, export, workspace templates, presentation and tabs

- **Import** (`POST /api/ws/import`, which streams progress):
  - Formats: Markdown, ZIPs of Markdown, and Notion export ZIPs. Notion ids are stripped, `_all.csv` becomes a database with typed columns, rows get their Markdown pages, and links between files are rewritten.
  - Limits: 50 MB ZIP, 3,000 entries, 250 MB uncompressed, 1,000 pages, 10,000 rows, 200 images.
  - Safety: zip bombs and paths that try to leave the import folder are refused, and a failed import deletes what it created.
- **Export:**
  - **Pages:** Markdown, HTML (sent with a sandbox CSP) and "Print / Save as PDF" through the browser. The PRD's Puppeteer on Cloud Run isn't deployed (B21).
  - **Workspace export (admins):** a ZIP in the same layout the importer reads (folders, `.md`, `.csv`), downloaded through a 10-minute signed link. It holds only pages the admin can view.
  - **Round trips:** Markdown and CSV round-trip on test fixtures. The deliberate normalisations (for example soft breaks to spaces, `*italic*` to `_italic_`) are listed in the tests.
- **Save as template** needs full access, because a workspace template can be read by every member. It is a copy of the page tree, hidden from the sidebar, search, mentions and My Tasks. Admins or the person who saved it can delete it.
- **Presentation mode** splits a page at dividers. Pages without dividers split at H1s, then H2s.
- **Tabs block:** a container whose child blocks are the tabs, so everything lives in the shared Yjs document and collaborates normally. Which tab is open is per person.

## ADR-031: CRM record links, offline reading, accessibility and performance

- **CRM record links (`crm_link`).**
  - Storage: rows store CRM record ids only, at most 25. Contact names and emails are never copied into the workspace.
  - Lookups: labels are resolved per viewer by `/api/ws/crm/resolve` and `/api/ws/crm/search`, using the CRM's own rules. Contacts are visible to admins and to people in `visibleTo`; guests get nothing.
  - Hidden records: one the viewer can't see shows "Restricted record". A missing contact looks the same as a hidden one, so nobody can test which contacts exist. Only listed fields are returned.
  - Picker: it searches the viewer's 500 newest visible records.
- **Offline reading.**
  - Service worker: registered only in production builds and only for `/w/`, so the CRM is never affected. It caches static assets, but never page loads or API responses. Only when the network fails does it open `/w/offline`.
  - Saved copies: the last 20 opened pages per person are kept as cleaned-up HTML in IndexedDB, keyed by uid, and deleted on sign-out together with the editor's local page caches. Firestore's own offline storage was rejected, because it would write CRM contacts to disk without separating people.
  - Sign-in: a profile sync that fails only because the device is offline no longer signs the person out.
- **Accessibility.**
  - Colours: faint grey text changed from `#6b7283` to `#838a9c`, and the brand blue from `#3b82f6` to `#2e70e3` (hover `#2563eb`), so white text on it meets 4.5:1. These colours are shared, so the CRM changes too.
  - Keyboard and screen readers:
    - visible focus outlines and a skip link;
    - the sidebar works as a keyboard tree;
    - menus use menu roles and arrow keys;
    - dialogs keep focus inside them (also the CRM's);
    - tables and boards have grid semantics and keyboard support.
- **Performance.** Database views, the editor, side panels and dialogs load only when first used, and BlockNote is no longer in the first download. The page route's first download dropped from 942 KB to 509 KB (compressed).
