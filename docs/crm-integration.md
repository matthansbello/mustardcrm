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

## Planned (later phases)

- `crm_link` property type and a read-only “CRM record page” (Phase 3 or 4; fields per open question Q3).
