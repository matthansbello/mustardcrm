# Phase 3 report: work management, automations and Google

Mustard Workspace Phase 3 (notionprd.md §8) is built, tested in code, and builds for production. Nobody has yet signed in and used it in a browser, and nothing has been deployed. The Google features also need a Google Cloud setup before they do anything (`docs/runbooks/google-integrations.md`).

## What Phase 3 adds

| Area | What works |
|---|---|
| Views | **Calendar** (month and week, drag to reschedule, drag the edge to change the end, click a day to add). **Timeline** (day/week/month/quarter, drag and resize bars, dependency arrows). **Gallery** (cover, card sizes). **Chart** (bar, line, donut; grouping; a data-table fallback). **Form** (builder, internal fill-in, public link with rate limiting and a honeypot; each submission creates a row). |
| Relations and rollups | One- and two-way relations, optionally limited to one page. Rollups: count, count values, unique, sum, average, min, max, median, range, earliest, latest, percent checked, **percent complete** (status in the Complete group) and show original. Rollups filter, sort, group and chart like any property. |
| Sub-items and dependencies | Switched on from the database's More menu. Sub-items nest under their parent in tables (collapsible). Dependencies draw arrows in the timeline. |
| Row templates | "New ▾" menu: blank, from a template, set a default, edit, and **repeat** (every N days, weeks on chosen weekdays, or months on a day, at a time in the workspace timezone). |
| Project templates | Projects & Tasks, Sprints, Meeting Notes, Docs Wiki, Content Calendar, Cohort & Class Tracker, OKRs. Installed from Home or the sidebar with sample rows, related databases, views and page content. |
| My Tasks / Home | Open rows where a person property includes you, grouped Overdue / Today / Next 7 days / Later / No due date, plus upcoming Google Calendar events and recent pages. |
| Reminders | On date properties: on the day, 1/2/7 days before (all-day dates) or at the time, 15 min, 1 h, 1 day before (timed dates). Delivered to the inbox. |
| Dashboards | Linked database blocks remember their view, so a page of tables, boards and charts works as a dashboard. |
| Automations | When … If … Then … with 7 triggers (page added, property edited, date arrives, scheduled, form submitted, button clicked, webhook) and 11 actions (set properties, add page, edit pages, notify, email, Google Chat, Calendar event, webhook, AI autofill, which fails until Phase 4, duplicate, archive). Preview, run history, retry, a failure badge in the toolbar. |
| Buttons | A button property on rows and a `/button` block on pages, using the same actions. |
| Google | Per-member connection by feature. Calendar sync for date properties (both directions, with push when a verified domain is set), Drive picker, embeds and attachments, Docs and Sheets import, Sheets export (one-off or hourly), send a page with Gmail, directory search for people, Google Chat webhooks. |

## How it was built

Four parallel workstreams (views, automations, Google, templates) were each given their own files and a shared model; I built relations, rollups, sub-items, row templates, My Tasks, reminders and recurrence, wired the four together, and reviewed their security notes. See ADR-022 to ADR-025 in `docs/decisions.md`.

## Checks run

- **Unit tests:** 1,431 pass across 36 files. New this phase: rollups and relation sync, My Tasks grouping, reminders and recurrence, the five view types' maths and form validation, the automation engine (every trigger and action, the loop guard, access checks), the Google modules (mocked Google), and all seven templates (validator, resolver, an installer test against a fake Admin SDK, and the Yjs content checked against a headless BlockNote editor).
- **Firestore rules tests:** 178 pass against the emulator, including 13 new ones: reminders are readable only by the people reminded, automations and run logs follow the database, Google connections are owner-only, secrets are unreadable, a client can't mint or change a public form link, and clients can't set template, recurrence, computed or sub-item fields.
- **Type-check:** clean for the app, the workspace functions, the CRM functions and the collab server.
- **Builds:** `next build` succeeds; the workspace functions bundle exports 18 functions.
- **Smoke test** on a local production server: every new API route returns 401 without a sign-in; unknown public form tokens and webhook ids return 404.
- **Not run:**
  - nothing has been clicked through in a browser (drag interactions, chart layout, forms, the automation builder, template installs);
  - no real Google calls (consent, Calendar push, Drive, Sheets, Gmail, Chat);
  - Storage rules tests still need JDK 21 (B4).

## Security notes

- **Two-way relations** are created only through the server, which requires edit access to both databases. The sync function only mirrors a pairing that points both ways, so a forged pairing (clients can edit their own database's schema) does nothing.
- **Rollups** are computed from what the viewer can read; a rollup over a database you can't open shows nothing.
- **My Tasks** is read with the Admin SDK and filtered by page access.
- **Reminders** are claimed with an update precondition, so overlapping runs never send twice, and `notify()` skips anyone who can't read the page.
- **Automations** re-check the creator and the last editor on every run (ADR-024). Outbound webhooks refuse internal addresses, including after DNS lookup.
- **Public forms:** the token is issued only by the server (rules test), submissions are validated against the form's fields, bodies are capped at 64 KB, and there's a per-IP limit and a honeypot. Person and file questions are internal-only.
- **Google:** encrypted refresh tokens, per-feature scopes, signed OAuth state bound to a one-time cookie, server-side Calendar sync settings, and Chat URLs restricted to Google's domain (ADR-025).
- **Open:** button actions are checked when clicked, not when saved (B14); public form and webhook rate limits are per server instance (B15).

## Differences from the PRD

- Automations run inside triggers, not Cloud Tasks (ADR-024).
- Templates live in `lib/workspace/shared/templates`, not `packages/shared/templates` (no monorepo, ADR-001).
- Inline `@date` reminders aren't built (B17); dashboards stack vertically (B18).
- Relation and person/file questions aren't available on public forms.
- AI autofill is an action slot only; the model integration is Phase 4.

## Before deploying

1. Deploy the indexes first (`firestore.indexes.json` has four new ones) and wait for them to build.
2. Deploy rules, then `firebase deploy --only functions:workspace`.
3. As an admin, run **Settings → Maintenance → Rebuild My Tasks** once.
4. For Google: follow `docs/runbooks/google-integrations.md` (OAuth redirect URI, Picker key, KMS key or `WS_TOKEN_ENC_KEY`, secrets for the functions, and a verified domain for Calendar push).
