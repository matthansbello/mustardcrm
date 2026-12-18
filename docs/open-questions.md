# Open questions: Mustard Workspace

Questions for Matthew (notionprd.md §15), and conflicts found while building. Each lists what was assumed so work could continue. Replace the assumption with the answer once it's confirmed.

## From the PRD (§15)

| # | Question | Assumed for now |
|---|---|---|
| Q1 | Which Google Workspace domain(s) may sign in, and does MustardHQ use Google Workspace? | **Conflict:** the CRM lets **anyone** who signs in join the shared organization (`/api/auth/sync`), while §6.1 asks for a domain allow-list enforced by a `beforeUserCreated` blocking function. The workspace follows the CRM: every CRM member is a workspace member (ADR-003). No blocking function was added, because it would also change who can sign in to the CRM, and that needs approval. To restrict sign-in, confirm the domains and whether the CRM should apply the same rule. |
| Q2 | Which GCP region is the project in? | Firestore is in **nam5** and the CRM's functions run in `us-central1`. Workspace functions use `us-central1` too, so data stays in one region. |
| Q3 | Which CRM collections and fields should `crm_link` expose? | Not built (Phase 1 has no `crm_link`). Suggested: contacts (name, email, company, owner), companies (name, domain), deals (name, stage, value). |
| Q4 | Is there a transactional email provider to reuse for notifications? | Not needed in Phase 1. The CRM sends through each user's Gmail or Zoho mailbox, which isn't suitable for system email. |
| Q5 | Typesense Cloud or self-hosted on Cloud Run? | Undecided. Search runs on the server over title and preview (ADR-006). Databases over 5,000 rows aren't supported yet. |
| Q6 | Monthly AI budget ceiling? | Phase 4. |
| Q7 | Which project templates matter first? | Phase 3. |

## Raised during the build

| # | Question | Assumed for now |
|---|---|---|
| B1 | Should workspace admins be able to invite **guests** who aren't on the CRM team? | No. Guests need a way into Firebase Auth that doesn't join them to the CRM organization (today every sign-in joins it). This needs a CRM change, so it needs approval first. |
| B2 | Is Hocuspocus on Cloud Run approved for Phase 2 (new service, cost)? | Phase 1 saves Yjs through a Next.js route (ADR-005) and is ready for Hocuspocus. |
| B3 | Light theme? | Dark only, to match the CRM (ADR-007). |
| B4 | The rules tests for **Storage** need JDK 21 (`firebase-tools` 15). This machine has Java 17. | The Firestore rules tests (112) pass. The Storage rules tests are written but not yet run. Install JDK 21 (`brew install --cask temurin@21`) and run `npm run test:rules`. |
| B5 | Should the CRM sidebar link be called “Docs & wiki” or “Workspace”? | “Docs & wiki”, because the CRM already labels its main nav group “Workspace”. |
| B6 | Does any CRM write need approval? | None in Phase 1. The workspace only **reads** `organizations/{orgId}/users/{uid}` on bootstrap. |
