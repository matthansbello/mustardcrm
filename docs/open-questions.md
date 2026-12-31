# Open questions: Mustard Workspace

Questions for Matthew (notionprd.md §15), and conflicts found while building. Each lists what was assumed so work could continue. Replace the assumption with the answer once it's confirmed.

## From the PRD (§15)

| # | Question | Assumed for now |
|---|---|---|
| Q1 | Which Google Workspace domain(s) may sign in, and does MustardHQ use Google Workspace? | **Resolved (2026-12-30): joining is invite-only** (ADR-020). Admins and managers invite people, and nobody else can join. A domain allow-list (a `beforeUserCreated` blocking function) is no longer needed. It could still be added on top to stop stray Firebase Auth accounts from being created at all (today they're deleted on first sign-in). |
| Q2 | Which GCP region is the project in? | Firestore is in **nam5** and the CRM's functions run in `us-central1`. Workspace functions use `us-central1` too, so data stays in one region. |
| Q3 | Which CRM collections and fields should `crm_link` expose? | **Built in Phase 4 (ADR-031):** contacts (name, email, phone, job title, company, lifecycle stage, tags), companies (name, domain, industry, size), deals (title, stage, value, expected close). Say if any field should be added or removed. |
| Q4 | Is there a transactional email provider to reuse for notifications? | Phase 2 queues email in `ws_mail` for the **Trigger Email from Firestore** extension (ADR-015), which needs an SMTP provider (e.g. SendGrid, Mailgun, Google Workspace SMTP relay). Nothing is sent until the extension is installed with its collection set to `ws_mail` and `WS_EMAIL_ENABLED=true`. Which provider? |
| Q5 | Typesense Cloud or self-hosted on Cloud Run? | Undecided. Search runs on the server over title and preview (ADR-006). Databases over 5,000 rows aren't supported yet. |
| Q6 | Monthly AI budget ceiling? | **Defaults in Phase 4:** 2M tokens per member and 20M per workspace per month, 20 requests per member per minute; admins change them in Settings → AI, which also shows estimated cost. AI is off until an admin turns it on. What ceiling should we set? |
| Q7 | Which project templates matter first? | Phase 3. |

## Raised during the build

| # | Question | Assumed for now |
|---|---|---|
| B1 | Should workspace admins be able to invite **guests** who aren't on the CRM team? | Not yet. With invite-only access (ADR-020), a guest invitation would be a new invite type that joins the workspace but not the CRM. Say if it's wanted. |
| B2 | Is Hocuspocus on Cloud Run approved (new service, cost)? | Built (`collab/`, ADR-011) but **not deployed**. With one instance scaling to zero, expect a few dollars a month at MustardHQ's size, plus egress. Until it's deployed and `NEXT_PUBLIC_COLLAB_URL` is set, pages save through the API route and there are no live cursors. |
| B3 | Light theme? | Dark only, to match the CRM (ADR-007). |
| B4 | The rules tests for **Storage** need JDK 21 (`firebase-tools` 15). This machine has Java 17. | The 165 Firestore rules tests pass against the emulator jar. The Storage rules tests are written but haven't run yet. Install JDK 21 (`brew install --cask temurin@21`) and run `npm run test:rules`. |
| B5 | What should the CRM's link to the workspace be called? | **Resolved:** “Docs & Workspace”, at the top of the CRM sidebar, because it is now the primary app (ADR-019). |
| B6 | Does any CRM write need approval? | Approved on 2026-12-30: invite-only sign-up, per-contact sharing (ADR-020 and ADR-021) and the security fixes in `docs/phase-2-report.md` change CRM rules and code. The workspace itself still only **reads** CRM users (bootstrap, `wsOnCrmUserWritten`). |
| B7 | Phase 2 multi-user tests (Playwright, 2–5 browser contexts) | Not written: they need the collab server running with real Firebase Auth users. Add once B2 is approved (a staging project is the safer place). |
| B8 | Web push notifications (FCM, optional in §7)? | Not built. Needs a service worker, VAPID keys and per-device token storage. Say if it's wanted. |
| B9 | Published-page links reuse the same token after unpublish and republish. | Kept (old links work again, as in Notion). If a link leaks, there is no "reset link" yet; say if it's needed. |
| B10 | Should managers see every contact? | No. Only admins see every contact (ADR-021). Managers see their own contacts and those shared with them, like reps. Say if managers should see all. |
| B11 | Should deals and companies also be per-person? | Not changed: only contacts were asked for. A deal holds just a `contactId` and shows no contact details. |
| B12 | A full Content-Security-Policy (`script-src`, `connect-src`) | Today's CSP only blocks framing, plugins and `<base>` changes (`next.config.mjs`). A strict script policy needs nonces for Next's inline scripts and a list of every Firebase and Google endpoint. It's a follow-up that should be tested in staging. |
| B13 | Existing contacts need `visibleTo` before the new rules go live. | Run `scripts/backfill-contact-visibility.mjs` first (`docs/runbooks/security-rollout.md`). Contacts with no owner become admin-only unless `--unowned=<uid>` is given. |
| B14 | Button actions live in the database schema, which editors write directly. | They are re-checked when clicked (the clicker's own access applies), so a button can't do more than the person clicking it. Validating them when saved needs a server route for schema edits; say if wanted. |
| B15 | Rate limits for public forms and inbound webhooks are per server instance. | Fine at MustardHQ's size. A hard limit across instances needs a shared counter (Firestore or Redis). |
| B16 | Google integrations need a Google Cloud setup (OAuth redirect, Picker key, KMS key, a verified domain for Calendar push). | Built and unit-tested with mocked Google; nothing runs until configured (`docs/runbooks/google-integrations.md`). |
| B17 | Inline `@date` reminders in page text (§8.1). | Not built; reminders work on date properties. |
| B18 | Dashboards as side-by-side columns. | Dashboards are a vertical stack of linked views; BlockNote's multi-column blocks are a separately licensed package. |
| B19 | AI needs a Gemini API key. | Add `GEMINI_API_KEY` to Netlify (server) and as a Secret Manager secret for the workspace functions (`firebase functions:secrets:set GEMINI_API_KEY`). The indexing, autofill and job functions won't deploy until the secret exists. Then turn AI on in Settings → AI and click **Rebuild search index**. |
| B20 | Image generation for covers (§9.2.8). | Hidden: Google's current image models use a different API than Genkit's text models. Say if it's wanted. |
| B21 | Server-side PDF export (Puppeteer on Cloud Run, §9.3). | Not deployed. "Print / Save as PDF" uses the browser's print instead. A Cloud Run renderer can be added if pixel-perfect PDFs are needed. |
| B22 | Meeting recordings over 14 MB (about 2 hours) are refused. | Longer files need Gemini's Files API upload; say if needed. |
| B23 | The workspace export runs inside one request (up to 5 minutes). | Fine for today's size; a very large workspace would need a background job. |
| B24 | Lighthouse (Performance ≥ 85, Accessibility ≥ 95) and real-device load time. | Not measured: the main route needs a signed-in session. Run Lighthouse from a signed-in Chrome profile after the next deploy. |
| B25 | The accessibility pass changed shared brand colours (blue `#3b82f6` → `#2e70e3`, faint text lighter), so the CRM changes too. | Needed for WCAG AA contrast. Say if the CRM should keep the old colours. |
| B26 | When the agent edits a page, people who have it open with live co-editing see the change only after the collab server reloads it. | Nothing is lost. A push from the server to the collab server can be added with B2. |
