# Mustard Workspace ↔ Mustard CRM integration

Every place the workspace touches the CRM (notionprd.md §11). By default the workspace treats CRM data as **read-only**.

## Shared infrastructure

| Shared item | How the workspace uses it |
|---|---|
| Firebase project and Auth users | Same users, same sign-in page (`/login`). No separate accounts. |
| `AuthGuard`, `lib/firebase/*` | Reused unchanged for `/w/*` and `/workspace`. |
| `proxy.ts` | Matcher extended with `/workspace` and `/w/:path*`, the same soft gate as the CRM routes. |
| Brand (`app/globals.css`, `components/brand`, `components/ui`) | Reused. The workspace adds `app/(workspace)/w/[workspaceId]/workspace.css` for the editor only. |
| Firestore rules, indexes, Storage rules | The workspace adds blocks after the CRM's, all `ws_*`, `uploads/`, `ydocs/` and `versions/`. The CRM's own blocks changed only for the approved access and security work (ADR-020, ADR-021, `docs/phase-2-report.md`), not because of the workspace. |
| Cloud Functions | A separate codebase `workspace` (`functions-workspace/`). |

## Reads from CRM data

| What | Where | Why |
|---|---|---|
| `organizations/{MUSTARD_WORKSPACE_ID}/users/{uid}` | `lib/workspace/server/bootstrap.ts` (`POST /api/ws/bootstrap`) and `getWsContext` (every workspace API request), through the Admin SDK | Decide workspace membership and role: CRM `admin` becomes workspace `admin`, any other role becomes `member`, and an inactive or missing CRM user is suspended. |
| The same documents, on every write | `wsOnCrmUserWritten` (functions-workspace) | Suspend workspace access and end sessions as soon as someone is deactivated or removed in the CRM; follow CRM role changes. |
| ID token custom claims (`orgId`, `role`) | Not used. The membership document is the source of truth. | — |

## Writes to CRM data

**None from the workspace.** Any future write must go through an approved callable function, listed in `docs/open-questions.md` first. (The CRM's own `/api/crm/team/deactivate` also suspends the person's `ws_members` doc; that is a CRM write to workspace data, not the other way round.)

## UI links

- Docs & Workspace is the primary app (ADR-019): `/` and sign-in open `/workspace`, which redirects to `/w/{workspaceId}`.
- The CRM sidebar starts with **Docs & Workspace** (`components/layout/Sidebar.tsx`).
- The workspace sidebar has **Mustard CRM**, and its switcher has **Open Mustard CRM**; both open `/dashboard` and are hidden from guests.
- Workspace Settings links admins to the CRM **Team** page to manage people.

## `crm_link` property (Phase 4, notionprd.md §11)

A database property that links a row to CRM records. Code: `lib/workspace/shared/crmLink.ts` (whitelists, value sanitiser), `lib/workspace/core/crm/access.ts` (access filtering, pure and tested in `lib/workspace/core/crm/__tests__/access.test.ts`), `lib/workspace/server/crm.ts`, `components/workspace/database/CrmLinkCell.tsx`, `lib/workspace/client/crmLinks.ts`.

**Collections and fields (whitelist; anything else is rejected or ignored):**

| Collection | Fields the workspace may read | Label | Default chip fields |
|---|---|---|---|
| `organizations/{orgId}/contacts` | name (`firstName` + `lastName`), `email`, `phone`, `title`, `companyName`, `lifecycleStage`, `tags` | name (falls back to email) | email |
| `organizations/{orgId}/companies` | `name`, `domain`, `industry`, `size` | name | domain |
| `organizations/{orgId}/deals` | `title`, `stage`, `value` (shown in US dollars, like the CRM), `expectedCloseDate` | title | stage, value |

Never read or returned: `customFields`, notes/activity sub-collections, `ownerId`, `visibleTo` (read on the server for the access check only), `contactIds`, mailbox data, sequences, anything else.

**Stored value:** an array of CRM record ids only (≤ 25, each `[A-Za-z0-9_-]{1,128}`). Names and emails are **never** stored on the row, because people who can see the row may not be allowed to see the contact. Server-side writes (API row creation, CSV import, automations, templates) go through `sanitizeValue` → `sanitizeCrmLinkValue`. Browser writes go through the picker, which saves sanitised ids; Firestore rules can't validate per-key shapes inside `properties`, so a hand-crafted client write could store other strings, but they can only ever resolve to placeholders (the resolve route ignores malformed ids and filters every record by CRM access).

**Property settings** (`crmCollection`, `displayFields`) live on the database schema. An unknown collection (anything outside `contacts`, `companies`, `deals`) shows nothing; unknown display fields are dropped.

**Reads (Admin SDK, read-only):**

| Route | What it reads | Access rule |
|---|---|---|
| `GET /api/ws/crm/search?collection=&q=` | The newest 500 records (contacts: of those the caller can see), whitelisted fields + `visibleTo`; matched in memory against every word of `q`; top 20 returned | Workspace member (`getWsContext`), **not a guest**, and an active CRM user (`organizations/{orgId}/users/{uid}.status == 'active'`). Contacts: admins see all, anyone else only `visibleTo` contains their uid (ADR-021), using the CRM's `visibleTo`+`createdAt` index. Others get 403. |
| `POST /api/ws/crm/resolve { collection, ids ≤ 100 }` | `getAll` of those ids with a field mask | Same rules. Ids the caller may not see come back as `{ status: 'restricted' }` (chip: **Restricted record**). A missing contact looks identical to a hidden one (no existence probing); missing companies/deals say **Deleted record**. Guests and non-CRM users get only placeholders, with no CRM reads. |

Both responses are `Cache-Control: private, no-store`; the service worker never touches `/api/*`. Resolved records are kept in browser memory only (not IndexedDB, not the offline copies) and dropped when the signed-in user changes.

**Search limits:** the picker searches the caller's 500 newest records per collection (Firestore has no full-text search); records outside that window can't be found by the picker (they still display once linked), and the picker says so when the window is full. A prefix index or a search service would lift this. Linked records are searchable in "Search within database", filterable (`contains` / `does not contain` / empty on labels) and sortable by label in the browser, using labels resolved for the viewer; server-side renders (Sheets export, automations, CSV built on the server) see record ids, never CRM data.

**UI links into the CRM** ("Open in CRM" in the preview): contacts open `/contacts?contact={id}` (the contacts page opens that contact's panel if the viewer can see it — a 3-line change in `ContactsPageContent.tsx`), companies `/companies?q={name}` (prefills the search — a 4-line change in `companies/page.tsx`), deals `/deals` (no per-deal route).

## PWA and offline copies

The service worker (`public/sw.js`) is scoped to `/w/` and never controls CRM routes. Offline copies of pages (`mustard-offline` IndexedDB) contain workspace page content only; database views (and so `crm_link` chips) are not copied. All offline data, and the workspace's local Yjs caches, are deleted on sign-out (`signOutUser`). `useAuthStore` no longer signs people out when the profile sync fails only because the device is offline.

## Planned (later phases)

- A read-only “CRM record page” that embeds a live view of a CRM record (optional in §11).
