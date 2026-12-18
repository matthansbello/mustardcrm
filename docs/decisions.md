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

**Limits.** There are no live cursors, and other people's changes show up on their next save, not keystroke by keystroke. Both are Phase 2 work.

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
