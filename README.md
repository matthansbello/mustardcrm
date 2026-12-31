# Mustard

CRM + cold email platform for sales teams on Google Workspace.

Mustard combines contact/pipeline CRM with multi-step cold email sequences sent **natively from connected Gmail or Zoho Mail inboxes** — with open/click/reply tracking, deliverability-safe sending caps, and a motion-rich dark UI.

## Stack

| Layer | Tech |
|-------|------|
| App | Next.js 16 (App Router), React 19, TypeScript 7, Tailwind CSS 4 |
| Runtime | Node.js 24 (Netlify and Cloud Functions) |
| State | Zustand, TanStack Query / Table |
| Motion | GSAP (ScrollTrigger, Flip, custom hooks) |
| Backend | Firebase Auth, Firestore, Cloud Storage, Cloud Functions (2nd gen) |
| Email | Gmail API (`googleapis`) and Zoho Mail REST API, both via OAuth 2.0 |
| Import | PapaParse + SheetJS (CSV/XLSX) |

## Features

- Sign in with Google, Microsoft, Apple, GitHub, email + password, or a passwordless email link
- **Docs & Workspace is the primary app** (`/` opens it); the CRM is one click away
- **Invite-only:** admins and managers invite people; nobody else can join
- **Per-person contacts:** each contact is visible to its owner, the teammates it's shared with, and admins. Companies, deals and sequences are team-wide
- Send from Gmail / Google Workspace **or Zoho Mail** (any user can connect either, whatever they signed in with)
- Contacts, companies, deals (Kanban with GSAP Flip drag)
- Contact lists and tags: select contacts to add them to lists or tag them in bulk, filter by list or tag, manage lists (`organizations/{orgId}/lists`, membership in each contact's `listIds`)
- CSV/XLSX bulk import with mapping, validation, live progress, and an optional target list
- Sequence builder with personalization tokens, launch guards, and audiences by list, tag or stage
- Scheduled send engine (`onSequenceTick`) with idempotent sends
- Open/click tracking pixels + reply detection (Gmail Pub/Sub push; Zoho Mail mailbox search every 30 min and before each follow-up)
- Team invites, roles, deactivate + reassignment
- Dashboard KPIs from aggregation stats

## Getting started

### 1. Install

```bash
npm install
npm --prefix functions install
```

### 2. Environment

```bash
cp .env.example .env.local
```

Fill in Firebase client/admin credentials, Google OAuth client, and:

| Variable | Notes |
|----------|--------|
| `TOKEN_ENCRYPTION_KEY` | ≥32 chars — encrypts Gmail / Zoho refresh tokens |
| `ZOHO_CLIENT_ID` / `ZOHO_CLIENT_SECRET` | Optional — enables “Connect Zoho Mail” (see below) |
| `CRON_SECRET` | Protects `/api/cron/sequence-tick` |
| `GOOGLE_REDIRECT_URI` | Default: `http://localhost:3000/api/auth/google/callback` |
| `FIREBASE_SERVICE_ACCOUNT` | Optional: whole service-account JSON in one value (instead of `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`). Verify with `npm run check:firebase` |
| `MUSTARD_ADMIN_EMAILS` | Comma-separated emails that can always join, as admins. Everyone else needs an invitation, which sets their role |
| `NEXT_PUBLIC_AUTH_METHODS` | Which sign-in buttons to show (`google,microsoft,apple,github,password,emaillink`) |

Generate secrets:

```bash
node -e "const c=require('crypto'); console.log(c.randomBytes(32).toString('base64url')); console.log(c.randomBytes(32).toString('hex'));"
```

### 3. Google Cloud / Firebase

1. Create a Firebase project (Auth, Firestore, Storage, Functions on Blaze). Under **Authentication → Sign-in method**, enable each provider listed in `NEXT_PUBLIC_AUTH_METHODS` (Google, Microsoft, Apple, GitHub, Email/Password with **Email link** turned on). Add your deployed domain under **Authentication → Settings → Authorized domains**.
2. Enable **Gmail API** and **People API**.
3. Configure OAuth consent screen + Web client; add the redirect URI above.
4. Create Pub/Sub topic `gmail-push` for Gmail `users.watch` (reply detection).
5. Set `.firebaserc` project id and deploy rules/functions when ready.

### Zoho Mail (optional)

1. Go to the [Zoho API Console](https://api-console.zoho.com) → **Add Client** → **Server-based Applications**.
2. Homepage URL: your app URL. Authorized Redirect URI: `https://<your-domain>/api/auth/zoho/callback`
   (add `http://localhost:3000/api/auth/zoho/callback` for local testing).
3. Open the client's **Settings** tab and enable **Multi-DC** so mailboxes in the EU, India, Australia, etc. can connect.
4. Copy the Client ID / Secret into `ZOHO_CLIENT_ID` / `ZOHO_CLIENT_SECRET` (Netlify **and** Cloud Functions env).

Scopes requested: `ZohoMail.messages.CREATE`, `ZohoMail.messages.READ`, `ZohoMail.accounts.READ`.

### 4. Run locally

```bash
npm run dev
```

App: [http://localhost:3000](http://localhost:3000)

Optional emulators:

```bash
npm run emulators
```

## Migrating existing data to the shared workspace

Older versions gave each Gmail user / email domain its own organization. To merge them:

```bash
node scripts/migrate-to-shared-workspace.mjs          # dry run
node scripts/migrate-to-shared-workspace.mjs --apply  # copy everything into MUSTARD_WORKSPACE_ID
```

### Why `package.json` pins `jose` 5 for `jwks-rsa`

firebase-admin 14 verifies sign-in tokens with `jwks-rsa`, which depends on `jose` 6 — an ES-module-only
package it loads with `require()`. Netlify's function runtime doesn't allow `require()` of ES modules, so
the Admin SDK crashed on load and every sign-in failed ("Could not load your workspace profile").
The `overrides` entry gives `jwks-rsa` `jose` 5, which ships CommonJS and has the same API it uses.
Remove it once `jwks-rsa`/firebase-admin stop depending on an ESM-only `jose`.

## Mustard Workspace (docs, wikis and project databases)

A workspace for MustardHQ that works like Notion: nested pages, a block editor, and databases with table, board, list, calendar, timeline, gallery, chart and form views. It shares this app, its sign-in and its Firebase project with the CRM. The spec is `notionprd.md`; what's built is in `docs/phase-1-report.md` to `docs/phase-4-report.md`.

- **Open it:** `/` and sign-in land here. It's also **Docs & Workspace** at the top of the CRM sidebar, or `/workspace`, which redirects to `/w/{workspaceId}`.
- **Members:** everyone on the CRM team. CRM admins are workspace admins. Manage people in **Team** (see `docs/crm-integration.md`).
- **Code:**
  - `app/(workspace)` holds the routes; `app/api/ws/*` holds the server routes (Admin SDK);
  - `components/workspace` holds the UI;
  - `lib/workspace/shared` holds pure, shared code (model, permissions, query engine);
  - `lib/workspace/server` and `lib/workspace/client` hold the server and client code.
- **Data:**
  - every Firestore collection starts with `ws_`;
  - page content is Yjs in Storage (`ydocs/{pageId}/snapshot.bin`);
  - uploads go to `uploads/{workspaceId}/{pageId}/`.
- **Rules and indexes** for the workspace are added after the CRM's in `firestore.rules`, `storage.rules` and `firestore.indexes.json`. Never edit the CRM blocks from workspace work.
- **Collaboration (Phase 2):** comments, inbox, presence, version history, publish to web, teamspaces. Live co-editing and cursors need the optional collab server in `collab/` (`docs/runbooks/collab-server.md`); without it pages save through the API.
- **Work management (Phase 3):** relations and rollups, sub-items and dependencies, row templates (with repeats), seven project templates, My Tasks on Home, reminders, dashboards (pages of linked views), automations and buttons, and Google integrations (Calendar sync, Drive, Docs/Sheets import and export, Gmail, Google Chat). Google needs setup first: `docs/runbooks/google-integrations.md`.
- **Formulas, AI and polish (Phase 4):**
  - formulas with an editor, usable in filters, sorts and automations;
  - AI: writing help in the editor, generating pages, databases, rows and formulas, AI autofill properties, smart search, Ask the workspace (answers with citations), a workspace agent that asks before every write, and meeting notes;
  - import (Markdown, Notion ZIP) and export (Markdown, HTML, print to PDF, workspace ZIP for admins);
  - save as template, presentation mode, a tabs block, archive;
  - CRM record links that follow the CRM's contact visibility;
  - offline reading of recent pages.

  AI needs `GEMINI_API_KEY` and an admin turning it on in Settings → AI. Without a key, `WS_AI_FAKE=1` runs a fake model for local development.
- **Functions:** a separate codebase, bundled with esbuild so it shares `lib/workspace/core`. `firebase deploy --only functions:workspace` deploys the workspace functions without touching the CRM's.
- **Tests:** `npm test` runs the unit tests (query and formula engines, AI with a fake model, import/export round trips, and more). `npm run test:rules` runs the rules tests and needs JDK 21 for the Firebase emulators.
- **Decisions and open questions:** `docs/decisions.md`, `docs/open-questions.md`.

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Next.js development server |
| `npm run build` | Production build |
| `npm run start` | Serve production build |
| `npm run typecheck` | Type-check the app (`tsc --noEmit`) |
| `npm run functions:build` | Compile Cloud Functions |
| `npm run functions:deploy` | Deploy Functions only |
| `npm run firebase:deploy` | Deploy Firestore, Storage, Functions |
| `npm run emulators` | Start Firebase emulators |
| `npm test` | Workspace unit tests (query engine, formula engine, Vitest) |
| `npm run test:rules` | Firestore + Storage rules tests in the emulators (needs JDK 21) |

## Project structure

```
app/                 # Next.js App Router (auth, dashboard, API) — `/` redirects to /workspace
scripts/             # One-off maintenance scripts (shared-workspace migration)
components/          # UI (CRM, sequences, team, layout, analytics)
lib/                 # Firebase, services, email, GSAP hooks, crypto
functions/           # Cloud Functions (tick, import, track, Gmail push)
functions-workspace/ # Mustard Workspace Cloud Functions (codebase "workspace": purge, digest, version thinning, page-change trigger)
collab/              # Mustard Workspace live-collaboration server (Hocuspocus, Cloud Run; optional)
docs/                # Mustard Workspace decisions, CRM integration, open questions, phase reports
tests/rules/         # Rules tests (@firebase/rules-unit-testing, own package.json)
types/               # Shared Firestore domain types
firestore.rules      # Security rules
storage.rules        # Storage rules
```

## API surfaces

| Endpoint | Purpose |
|----------|---------|
| `GET /api/auth/google` | Start Gmail OAuth |
| `GET /api/auth/zoho` | Start Zoho Mail OAuth |
| `GET /api/auth/zoho/callback` | Zoho OAuth code exchange |
| `POST /api/mailbox/disconnect` | Disconnect (and revoke) the caller's sending inbox |
| `GET /api/auth/google/callback` | OAuth code exchange |
| `POST /api/auth/session` | Firebase session cookie |
| `POST /api/auth/sync` | Create/refresh the user's profile (invite-only: refuses anyone without an invitation; sets role + claims server-side) |
| `POST /api/crm/contacts/lookup` | Which emails are already contacts (anyone's); ids only for contacts you can see |
| `POST /api/crm/team/deactivate` | Deactivate a teammate, reassign their contacts and deals, end their sessions (admins and managers) |
| `GET /api/track/open` | Open tracking pixel |
| `GET /api/track/click` | Click redirect tracker |
| `POST /api/cron/sequence-tick` | Dev/prod send cron (`x-cron-secret`) |
| `POST /api/webhooks/gmail` | Reply webhook / Pub/Sub |
| `/api/ws/*` | Workspace API (signed-in workspace members; see `lib/workspace/server`) |
| `POST /api/ws/databases/{id}/schema` | Relations (one- and two-way), deleting properties, sub-items, dependencies |
| `POST /api/ws/databases/{id}/templates` | Row templates: create a row from one, set the default, set a repeat |
| `GET /api/ws/my-tasks` | Open rows assigned to the caller |
| `/api/ws/automations/*` | Create, edit, preview, retry automations; run buttons |
| `/api/ws/integrations/google/*` | Per-member Google connection and the Google features |
| `/api/ws/ai/*` | AI: status, settings and usage (admins), editor, generate, search, autofill, ask, agent and its actions, chats, meeting notes |
| `POST /api/ws/import` | Import Markdown, a ZIP of Markdown or a Notion export (streams progress) |
| `GET /api/ws/pages/{id}/export?format=md\|html\|pdf` | Export a page |
| `/api/ws/exports/*` | Workspace export ZIP (admins) |
| `/api/ws/workspace-templates/*` | Save a page as a workspace template, use or delete one |
| `/api/ws/crm/*` | CRM record links: search and resolve, following CRM visibility |
| `GET/POST /api/forms/{token}` | Public form: definition and submission (no sign-in; rate-limited) |
| `POST /api/hooks/automations/{id}` | Inbound webhook trigger (secret in `x-webhook-secret` or `?secret=`) |

## Security notes

- Never commit `.env.local` or service account keys.
- Mailbox tokens (Gmail or Zoho) live encrypted in `tokens/{uid}` — Admin SDK only (Firestore rules deny client access).
- Prefer storing `TOKEN_ENCRYPTION_KEY` and `CRON_SECRET` as Firebase Functions secrets in production.

## License

Private — all rights reserved.
