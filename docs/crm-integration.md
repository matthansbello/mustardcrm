# Mustard Workspace ↔ Mustard CRM integration

Every place the workspace touches the CRM (notionprd.md §11). By default the workspace treats CRM data as **read-only**.

## Shared infrastructure

| Shared item | How the workspace uses it |
|---|---|
| Firebase project and Auth users | Same users, same sign-in page (`/login`). No separate accounts. |
| `AuthGuard`, `lib/firebase/*` | Reused unchanged for `/w/*` and `/workspace`. |
| `proxy.ts` | Matcher extended with `/workspace` and `/w/:path*`, the same soft gate as the CRM routes. |
| Brand (`app/globals.css`, `components/brand`, `components/ui`) | Reused. The workspace adds `app/(workspace)/w/[workspaceId]/workspace.css` for the editor only. |
| Firestore rules, indexes, Storage rules | The workspace adds blocks after the CRM's, all `ws_*`, `uploads/`, `ydocs/` and `versions/`. Nothing of the CRM's was changed. |
| Cloud Functions | A separate codebase `workspace` (`functions-workspace/`). |

## Reads from CRM data

| What | Where | Why |
|---|---|---|
| `organizations/{MUSTARD_WORKSPACE_ID}/users/{uid}` | `lib/workspace/server/bootstrap.ts`, through the Admin SDK on `POST /api/ws/bootstrap` | Decide workspace membership and role: CRM `admin` becomes workspace `admin`, any other role becomes `member`, and CRM `inactive` becomes suspended. |
| ID token custom claims (`orgId`, `role`) | Not used. The membership document is the source of truth. | — |

## Writes to CRM data

**None.** Any future write must go through an approved callable function, listed in `docs/open-questions.md` first.

## UI links

- The CRM sidebar has a **Docs & wiki** item that opens `/workspace`, which redirects to `/w/{workspaceId}` (`components/layout/Sidebar.tsx`).
- The workspace sidebar's switcher has **Back to Mustard CRM**, which opens `/dashboard`.
- Workspace Settings links admins to the CRM **Team** page to manage people.

## Planned (later phases)

- `crm_link` property type and a read-only “CRM record page” (Phase 3 or 4; fields per open question Q3).
