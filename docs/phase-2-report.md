# Phase 2 report: collaboration, plus the December 2026 security review

Mustard Workspace Phase 2 (notionprd.md §7) is built. This report also covers the security review of the whole app, CRM included, and three product changes Matthew asked for on 2026-12-30:

- joining is invite-only (ADR-020);
- contacts are visible only to their owner, the people they're shared with, and admins (ADR-021);
- Docs & Workspace is the primary app (ADR-019).

Nothing has been deployed yet. Follow `docs/runbooks/security-rollout.md`: the contact backfill must run before the new rules go live.

## What Phase 2 adds

| Area | What works |
|---|---|
| Comments | Inline comments on text, page discussions, comments on row properties. Replies, reactions, resolve and delete. A side panel opened with ⌘⇧C. |
| Inbox | Unread count in the sidebar, filters, mark read and archive. Each item links to the exact comment or block. |
| Notifications | Mentions, replies, assignments, shares and access requests. Email is immediate or an hourly digest per person, and stays off until `WS_EMAIL_ENABLED=true` and an email provider is chosen (Q4). |
| Presence | Avatars of who else is on a page; "X is editing" on database rows. |
| Live co-editing | Built in `collab/` (Hocuspocus) but not deployed (B2). Without it, pages save through the API. |
| Versions | Every 10 minutes of editing, plus named versions. Preview and restore (the current state is saved first). Thinned daily after 30 days. |
| History | Updates feed per page, an admin audit log, page view counts. |
| Sharing | "Inherited from …" in the Share dialog. Publish to the web (read-only, not indexed), with an optional duplicate button. |
| Teamspaces | Create, join, request access, private teamspaces, member management. |
| Jobs | `wsOnPageUpdated`, `wsEmailDigest`, `wsThinVersions`, `wsPurgeTrash`, and now `wsOnCrmUserWritten` (see below). |

## Checks run

- **Unit tests:** 1,157 pass (query engine, formula engine, property diffs, public-page cleanup).
- **Firestore rules tests:** 165 pass against the emulator. These include new tests for invites, per-person contacts, sequences, email events and import jobs, and for edits having to name their author.
- **Type-check:** `tsc` is clean for the app, the CRM functions and the workspace functions; the collab server type-checks too.
- **Builds:** the collab server and the workspace functions build. `next build` succeeds.
- **Smoke test:** on a local production server, the new routes return 401 without a valid sign-in, `/` redirects to `/workspace`, the invite-only copy is shown, and the security headers are present.
- **Not run:**
  - The Storage rules tests need JDK 21 (B4).
  - There are no multi-user browser tests (B7).
  - No one has yet signed in and used the new screens (contact sharing, invite-only messages) in a browser.

## Security review

Two independent reviews covered the workspace and the CRM. Each finding was checked against the code before it was fixed.

### Fixed in the CRM

| Finding | Fix |
|---|---|
| A rep could invite a second account of theirs as manager or admin, and invites could be edited to raise the role or change the email. | Only admins and managers invite. Nobody grants a role above their own. The invite id, organization and email can't change (rules and Team page). |
| `/api/auth/sync` let an unverified email claim an invite or an admin address, and an invite could change an existing member's role. | Invites and admin addresses count only for verified emails, and existing members keep their role. **Joining is now invite-only** (ADR-020). |
| Anyone signed in could see every contact. | Per-person contacts (ADR-021), enforced by rules. Server routes handle duplicate checks and deactivation. |
| Sequences could be pointed at someone else's mailbox, and anyone could edit anyone's steps or enroll people. | Senders must be the creator. Only the creator or a manager edits steps or enrolls; anyone may pause. A sequence only emails contacts its sender can see. |
| Rules-v2 wildcard: `match /{sub=**}` also matched the contact and sequence documents themselves, which bypassed their checks. | Those rules now match exactly one subcollection level. A regression test covers it. |
| `/api/webhooks/gmail` accepted unauthenticated writes. | Requires `CRON_SECRET` in a header. Gmail push uses the Pub/Sub function and is unaffected. |
| Secrets were compared with `===`, and the cron secret was accepted in URLs. | Constant-time comparison. The cron endpoints accept the secret only in a header (`/api/health` keeps `?key=` for uptime checkers; it reveals no data). |
| Open and click tracking could be forged, and click links were an open redirect. | Tracking links carry an HMAC signature (`TOKEN_ENCRYPTION_KEY`), and ids come from the stored send. Clicks redirect off-site only for a genuine send. |
| Mailbox connect (Google and Zoho OAuth) had no CSRF protection. | A one-time nonce in an httpOnly cookie must match the OAuth `state`. The connect must finish in the same browser. |
| Open redirect after sign-in through `?next=`. | Only same-site paths are accepted (no `//`, backslashes or control characters). |
| Storage: deactivated members could still upload, and imports accepted any file type. | Uploads need an active membership. Imports accept CSV, plain text and Excel only. |
| An import job could point at any Storage path. | Only paths under `organizations/{org}/imports/` without `..` are processed. Import jobs must name their creator as owner. |
| Email events (with recipient addresses) were readable by every member. | Admin-only. |
| Missing security headers. | `X-Frame-Options: DENY`, a CSP that allows no framing, plugins or `<base>` changes, `nosniff`, a referrer policy, a permissions policy and HSTS. A full script CSP is a follow-up (B12). |

### Fixed in Docs & Workspace

| Finding | Fix |
|---|---|
| **H1:** a published page served sub-pages that had their own restricted sharing, database rows, and pages from another workspace. | Each page in the chain from the published root must inherit sharing, be live, and not be a row or a database. Only such children are listed. |
| **L3:** published content still contained people's ids, private page titles and database ids inside mentions and links. | Published content is cleaned on the server. Duplicating a published page copies the cleaned version. |
| **H2:** deactivating someone in the CRM didn't remove their workspace access. | Every workspace request checks the CRM membership. `wsOnCrmUserWritten` suspends them and ends their sessions. Deactivating someone on the Team page does this at once. |
| **M1:** live-editing connections kept their old access after membership changes. | The collab server rechecks every connection each minute, closes connections whose sign-in has expired (the client reconnects with a fresh token), and caps message size. |
| **M2:** an editor could move a page anywhere and become its full-access owner at a section root; teamspace access travelled with moved pages. | Moving to a different parent needs full access; editors can still reorder. Section access is removed when a page leaves its section. |
| **M3:** changing a teamspace's default access re-shared pages whose owners had restricted them, and whoever first opened the workspace owned General. | Only pages still shared with the teamspace change. General is managed by workspace admins. |
| **L1:** an edit could leave out `updatedBy` and be credited to the previous editor. | Rules require every page, database and view edit to name its author. |
| **L4:** Trash showed titles of parent pages you can't see. | Only titles of pages you can see are shown. |
| **L5:** CSV exports could carry spreadsheet formulas. | Cells that a spreadsheet would treat as formulas are escaped. |
| **L6:** page content saves had no size limit. | 5 MB per save (REST and live editing). |
| **L8:** pages could be created, shared or archived under trashed, archived or locked pages, or in archived teamspaces. | Refused with a clear message. |
| **L9:** guests were added to the General teamspace's member list. | Only members are. |

### Known and accepted for now

- **L2:** guests can list the member directory, and presence shows other members which page someone has open. This matches Notion; guests don't exist yet (B1).
- **L7:**
  - Page icons and covers may point to external image URLs, so viewing them loads a third-party image.
  - Download links for uploaded files are long-lived links with an embedded token.
- **Published links:** they reuse the same token after unpublishing and republishing (B9).
- **Stray accounts:** sign-ups without an invitation create a Firebase Auth account that is deleted on their first sign-in. A blocking function could stop them being created at all (Q1).

## Not done in Phase 2

- **Not deployed:** the collab server (B2).
- **Not built:**
  - web push (B8);
  - guest invitations (B1);
  - multi-user browser tests (B7).
- **Waiting on a provider:** email (Q4).
