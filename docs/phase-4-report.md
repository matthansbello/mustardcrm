# Phase 4 report: formulas, AI and polish

Phase 4 of `notionprd.md` (§9) is built and covered by automated tests. It has **not** been clicked through in a browser, no real Gemini call has been made (tests use a fake model), and none of it is deployed. Decisions are ADR-026 to ADR-031 in `docs/decisions.md`; open items are B19–B26 in `docs/open-questions.md`.

## What was built

### Formulas (§9.1)
- The formula engine was already in the repo (hand-written lexer and Pratt parser, type checker, about 90 functions, 916 tests). Phase 4 connects it to the product.
- **Editor:**
  - syntax highlighting;
  - suggestions for properties, functions and methods, with docs for each function;
  - a live preview on a chosen row;
  - error underlines, and a clear message for circular references;
  - saving is blocked while there are errors;
  - "Write with AI" turns plain English into a checked formula.
- **Everywhere in databases:** values work in cells, filters, sorts, search, totals, CSV and Sheets export, and automation conditions and triggers.
- **Server cache** (`computed.formulas`) for automations and exports. It refreshes when a row or a database's columns change, and nightly for time-dependent formulas.

### AI (§9.2)
All AI features use Gemini through Genkit, behind one provider interface with a fake model for tests (ADR-026). AI starts switched off.

| Feature | Where | Notes |
|---|---|---|
| Writing help | `/ai`, Space on an empty line, "Ask AI" on a selection | Streams a suggestion: Accept, Insert below, Retry, Discard. Action items become to-dos. |
| Generate a page | Editor (empty page, slash menu) | The page title comes from the first heading. |
| Generate a database | Sidebar, slash menu | Previewed before it's created; only plain property types. |
| Generate rows | Database ⋯ menu | Previewed; unknown options and people are dropped and reported. |
| Formula from English | Formula editor | Only expressions that pass the type checker are offered. |
| AI autofill property | Add property → AI autofill | Summary, keywords, classify, sentiment, translate, pull out a number or date; re-runs when sources change; "Fill all rows" with progress. |
| Search with AI | Quick find (⌘K) | The model sees database schemas only, never row content. |
| Ask the workspace | ⌘J or sidebar | Answers with citations; says so when nothing relevant is found; history per person; scope to a page or teamspace. |
| Workspace agent | Same panel, Agent mode | Proposes changes with a preview; each runs only after you confirm; undoable; audited. |
| Meeting notes | `/meeting` | Record or upload audio (up to about 2 hours / 14 MB); transcript, summary, decisions, action items → Tasks database. |
| Settings → AI | Admins | On/off, monthly and per-minute limits, usage by member and feature with estimated cost, Rebuild search index. |

**Guardrails:**
- **Who can use AI:** guests can't.
- **What content may be sent:** content goes to the model only after checks for view permission, the inherited "AI excluded" setting, the teamspace AI switch and trash. It's always wrapped as delimited data, with an instruction to ignore commands inside it.
- **Limits:**
  - per member per minute;
  - per member and per workspace each month;
  - a friendly message when a limit is hit.

### Polish (§9.3, §10, §11)
- **Import:** Markdown, ZIPs of Markdown, and Notion export ZIPs (pages, databases from CSV with typed columns, rewritten links), with progress and limits.
- **Export:**
  - pages to Markdown, HTML, or the browser's "Save as PDF";
  - a workspace ZIP for admins in the same layout the importer reads.
- **Save as template** (full access): workspace templates appear in the template gallery.
- **Presentation mode:** splits at dividers, otherwise H1s or H2s, with keyboard navigation.
- **Tabs block:** named tabs with their own content; keyboard accessible.
- **Archived list:** a tab on the Trash page. Archived pages still open by link.
- **CRM record links:** a column linking rows to CRM contacts, companies or deals. Only ids are stored; each viewer sees details according to the CRM's own visibility rules, and a "Restricted record" otherwise.
- **Offline reading:** the last 20 opened pages, per person, are readable offline and deleted on sign-out. The workspace installs as an app; the service worker covers only `/w/`.
- **Accessibility:**
  - contrast fixes to the shared brand colours;
  - focus outlines and a skip link;
  - keyboard support for the sidebar tree, menus, dialogs, tables and boards.
- **Performance:** views, the editor, side panels and dialogs load when first used. The page view's first download went from 942 KB to 509 KB compressed; Home from 454 KB to 411 KB.

## Test results

| Check | Result |
|---|---|
| Type-check (`tsc --noEmit`) | Clean |
| Unit tests (`vitest run`) | 58 files, 1,680 tests pass (Phase 3 ended at 1,431). New tests cover: formulas in views, the server cache and automations; the AI core; generation; smart search; autofill; the chunker; retrieval (including the permission proof); the agent; meeting notes; import/export round trips; slides; CRM link access; the offline cache policy |
| Firestore rules tests (emulator) | 194 pass (16 new for Phase 4) |
| Storage rules tests | Not run: need JDK 21 (B4). The meeting-recording upload test is in that file. |
| Functions build | Both codebases build |
| Production build (`next build`) | Succeeds |
| Security review | 9 findings, all fixed (see below) |

**Permission proof (acceptance criterion):** the retrieval tests use a vector store that ignores every filter, then check that answers never draw on pages the asker can't view, AI-excluded pages, pages in a teamspace with AI off, other workspaces, or pages that lost access after they were indexed.

## Security review

An independent read-only review of all Phase 4 code found 1 high, 4 medium and 4 low issues. All were fixed. Also fixed while connecting the workstreams: the AI search index no longer includes templates, and a row's indexed text includes related-row titles only when every reader of the row may see them.

| # | Finding | Fix |
|---|---|---|
| H1 | Any admin could list and download another admin's workspace export, which holds that admin's private pages. | Exports are listed and downloadable only by the admin who made them. |
| M1 | Using a workspace template copied sub-pages' direct grants (for example to a guest) into the new copy. Saving a template could also copy sub-pages the saver couldn't view. | Copies skip sub-pages the person can't view. Copies made into or from templates, or placed somewhere new, take their permissions from the new parent. |
| M2 | Page rendering (used by the AI, the agent's page reading and the new exports) showed titles of related rows the person couldn't view. | Related titles appear only if the viewer can see them. Renders for other recipients (email) require every reader of the row to be able to see them. |
| M3 | Stored formula values weren't recomputed when a row was shared more widely, so new readers could see values built from rows they can't open. | A sharing change re-evaluates the row's formulas (with a test). |
| M4 | Cancelled or failed AI calls weren't counted against the limits. | Every model call is metered in the guard, including failures and cancellations (by estimate), and each call is counted once. |
| L1 | The agent put the current page's title (page content) into its system instructions. | The title goes to the model as delimited data. |
| L2 | A guest with edit access could trigger AI autofill by editing rows. | Autofill skips edits made by guests or inactive members. |
| L3 | "Fill all rows" kept running after its creator lost access, and wrote into rows the creator couldn't edit. | Each batch re-checks the creator, and rows they can't edit are skipped. |
| L4 | A template or copy lost an "AI excluded" setting inherited from above the original page. | The copy carries the exclusion explicitly. |

Still open (low): when an edit doesn't change `lastEditedBy`, autofill usage is charged to the previous editor. The totals are right, but the cost may show under the wrong member.

The review also confirmed these as sound:
- **AI checks:** every model call goes through the guard, page content always passes the access checks, and workspace content is always delimited.
- **Ask and the agent:** Ask re-checks each source live, and the agent writes only after confirmation (atomic, re-validated and audited).
- **Ownership:** chats, jobs and agent actions are checked against their owner.
- **Import:** limits, zip-bomb and path-traversal guards, and an image type allowlist.
- **Export and templates:** HTML exports are escaped and sandboxed, CSV formulas are guarded, and the template permission rules are right.
- **CRM links:** they follow the CRM's visibility, so nobody can test which contacts exist.
- **Offline:** the service worker never caches pages or API responses, offline copies are per person and deleted on sign-out, and their HTML is cleaned.
- **Rules:** the Phase 4 Firestore rules are correct.

## Known limitations
- **Formulas:**
  - board views can't group by a formula;
  - gallery and board cards hide formula values that have errors;
  - rollups aren't in Sheets export or page renders.
- **AI generation and autofill:**
  - image generation is hidden (B20);
  - page generation starts in the editor, not the new-page menu;
  - a generated database arrives as a page holding the database;
  - background autofill errors aren't shown in cells (they show on Generate and in the Fill-all summary).
- **Ask, agent and meeting notes:**
  - people co-editing live see agent edits after the collab server reloads (B26);
  - recordings over 14 MB are refused (B22);
  - pages written before Phase 4 need **Rebuild search index**.
- **Export:** PDF is browser print, not a server renderer (B21), and the workspace export runs in one request (B23).
- **CRM links:** the picker searches the 500 newest visible records, and labels refresh on reload.
- **Offline:** database views and images aren't available offline.
- **Not measured:** Lighthouse and real-device load time (B24).

## Deploying Phase 4
1. **Rules and indexes:** these depend on the security rollout (`docs/runbooks/security-rollout.md`). The live app must be on the new code before the rules go live.
2. **Gemini key** (B19): add `GEMINI_API_KEY` to Netlify, and to Secret Manager for the functions. Without it, the AI functions (indexing, autofill, jobs) won't deploy; deploy the rest by name.
3. **Functions:** `firebase deploy --only functions:workspace` once the secret exists.
4. **Turn AI on:** an admin enables AI in Settings → AI, sets the limits and clicks **Rebuild search index**.
