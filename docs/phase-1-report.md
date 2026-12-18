# Phase 1 report: Mustard Workspace

Status: **built and verified locally, not deployed.** Nothing has been deployed to Firebase or Netlify, and nothing has been committed.

## What was built

**App shell**
- Workspace at `/w/{workspaceId}`, entered from the CRM sidebar (**Docs & wiki**) or `/workspace`.
- **Sidebar:**
  - workspace switcher with a link back to the CRM;
  - Search (⌘K), Home, Settings & members;
  - Favorites, teamspaces and a Private section;
  - Trash and the keyboard-shortcuts sheet.
- **Page tree:** drag and drop to reorder and nest, including between sections. The expanded state persists in `localStorage`.
- **Quick find** (⌘K): searches on the server with ACL filtering and keyboard navigation.
- **Shortcuts:** ⌘K, ⌘\\ (hide the sidebar), ⌥N (new private page), and ? (shortcut sheet).
- **Responsive layout:** drawer navigation on mobile.

**Pages**
- **Page header:** breadcrumbs, save status, “edited …”, Share, Favorite.
- **“…” menu:** favorite, copy link, duplicate, move to…, lock/unlock, export as Markdown, archive, move to trash.
- **Hero:** icon picker (emoji grid, any pasted emoji, or an uploaded image) and covers (flat brand colours or an uploaded image).
- **Operations:** create, nest, reorder, move, duplicate (the whole subtree, including databases, views, rows and content), archive and unarchive, trash with undo, restore, and delete forever.
- **Banners** for trashed, archived and locked pages.
- **Sharing:** people, teamspaces or “Everyone at …”, with Full access / Can edit / Can comment / Can view, and inheritance from the parent. The server recomputes the ACL for the whole subtree, and a page can never be left without an owner.
- **Backlinks:** a “N backlinks” section built from links found when content is saved.
- **Trash page:** search, restore, delete forever, and days remaining. Database rows are included.
- **Purge:** a daily scheduled function deletes anything in the trash for over 30 days (`functions-workspace`, `wsPurgeTrash`).

**Editor** (BlockNote 0.58, Yjs, brand theme)
- **Default blocks:** paragraph, headings, bulleted, numbered, to-do and toggle lists, quote, code, table, image, video, audio, file, divider.
- **Custom blocks:** callout (emoji and tone), sub-page / link to page, web embed (iframe allow-list), table of contents, inline database, and linked database view.
- **@-mentions** of people, pages and dates.
- **Slash menu** with the workspace items, Markdown shortcuts, a drag handle per block, and the block menu.
- **Files:** uploads to `uploads/{ws}/{pageId}/…` (≤ 50 MB, type allow-list).
- **Block links:** `?block={id}` scrolls to the block and highlights it.
- **Saving:** content is kept offline in IndexedDB and synced when back online (ADR-005).

**Databases**
- **Kinds:** full-page, inline, and linked views of an existing database.
- **Property types:** title, text, number (with NGN, USD, GBP, EUR, percent and decimal places), select, multi-select, status, date (end date, time), person, checkbox, URL, email, phone, files, created/edited time, created/edited by, and unique ID (with prefix).
- **Table:**
  - inline editing, column resize, move left/right, add, hide, rename, change type and delete properties;
  - footer calculations;
  - a virtual window over 100 rows, arrow-key navigation between cells, and Backspace to clear a cell;
  - multi-select with bulk delete.
- **Board:** group by status, select, multi-select, person or checkbox; drag between columns and reorder within one; hide empty groups.
- **List view.**
- **Filters:** per-type operators, nested AND/OR groups up to 3 deep, relative dates.
- **Multiple sorts, search within the database, and multiple views per database** (add, rename, change layout, duplicate, delete).
- **Opening rows:** side peek, centre peek or full page. The peek has properties plus the row's own page content, with next/previous.
- **New rows** are pre-filled from the view's simple filters, so they stay visible.
- **CSV:** export of the current view; import with column matching, new Text properties for unknown columns, new options for select/status, and 500 rows per batch.

## Tests

| Suite | Result |
|---|---|
| `npm test`: query engine unit tests (filters, sorts, grouping, calculations, formats, dates) | **230 / 230 pass** |
| Firestore rules (`tests/rules`): every `ws_*` collection, server-only fields, locked pages, CRM smoke tests | **112 / 112 pass.** Run against the Firestore emulator under Java 17; the rules haven't changed since. |
| Storage rules (`tests/rules/storage.test.ts`) | **Not run yet.** Needs JDK 21 (open question B4). |
| `npx tsc --noEmit` (strict) | Clean |
| `next build` | Succeeds. All `/w/*` and `/api/ws/*` routes build. |
| `functions-workspace`: `npm run build` | Succeeds |
| Smoke test against `next dev` | `/api/ws/*` returns 401 without a valid token. `/w/*` redirects to `/login` without a session and renders with one. There are no new server log errors. |

**Not done:**
- No one has clicked through the signed-in flows in a browser. That needs a real sign-in. The data paths are covered by the rules tests, the type-checker and the server code, but the UI itself hasn't been exercised end to end.
- There are no Playwright E2E tests yet.

## Phase 1 criteria: status

| Criterion | Status |
|---|---|
| Domain-restricted sign-in | **Not done.** It conflicts with the CRM's open sign-in (Q1). |
| CRM rules, indexes and functions untouched | Done. The diffs are insertions after the CRM blocks, and functions are in a separate codebase. Confirm against the deployed config at deploy time (`docs/existing-firebase-audit.md`). |
| Page lifecycle (create … purge) | Done |
| Every listed block type | **Partly done.** Missing: synced block, bookmark with OG preview, columns, equation, breadcrumb block, and the button block (Phase 3). |
| Content survives refresh and works offline | Done (IndexedDB plus server merge) |
| Databases | **Mostly done.** Missing: row templates, bulk *edit* (bulk delete works), and drag-to-reorder columns (menu-based move instead). The 60 fps check on 5,000 rows hasn't been measured. |
| Quick find < 300 ms, ACL-safe | ACL-safe by construction. Latency hasn't been measured; it's a server scan with a 20 s cache (ADR-006). |
| Rules tests for every `ws_*` collection | Firestore: done. Storage: written, not run. |

## Known limitations

- **No live co-editing.** Other people's changes appear after they save (Hocuspocus is Phase 2).
- **Search** covers titles and the first 500 characters of each page (Typesense is undecided, Q5). Databases over 5,000 rows aren't supported yet.
- **Not built in Phase 1:**
  - guests and invitations (B1);
  - Inbox / notifications (Phase 2);
  - version history (Phase 2);
  - light theme (B3);
  - repositioning covers (covers are centred);
  - image thumbnails.
- **Workspace settings are read-only.** People are managed in the CRM's Team page.
- **No ESLint or Prettier config, and no CI pipeline was added for the workspace.** The repository doesn't have them for the CRM either, so adding them is a separate decision.

## Deploy steps (when approved)

```bash
firebase deploy --only firestore:rules,firestore:indexes,storage   # adds the ws_* blocks; check the CRM diff first
firebase deploy --only functions:workspace                          # wsPurgeTrash only
# then deploy the Next.js app as usual (Netlify)
```
