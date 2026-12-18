# Existing Firebase audit (before Mustard Workspace)

Audited before any workspace code was written (notionprd.md §0), against the live project and this repository. Re-run the commands at the end before each workspace deploy, and compare.

## Project

| Item | Value |
|---|---|
| Firebase project | `mustardownbooks` (from `.firebaserc`) |
| Firestore | `(default)` database, Native mode, location **nam5** (US multi-region) |
| Realtime Database | None |
| Hosting | One site, `mustardownbooks.web.app` (the app itself is served by Netlify) |
| Web apps | One: **MustardCRM** |
| Auth | Firebase Auth. Sign-in methods are configured in `NEXT_PUBLIC_AUTH_METHODS` (Google, Microsoft, Apple, GitHub, password, email link) |
| Storage | Default bucket, used by the CRM for imports and attachments |

## Cloud Functions (codebase `default`, all `us-central1`)

| Function | Trigger |
|---|---|
| `onGmailPushNotification` | Pub/Sub (Gmail watch) |
| `onImportJobCreated` | Firestore document created |
| `onSequenceTick` | Schedule |
| `refreshGoogleTokens` | Schedule |
| `sequenceTickHttp` | HTTPS |
| `trackClick` | HTTPS |
| `trackOpen` | HTTPS |

The workspace adds a **separate codebase, `workspace`** (`functions-workspace/`). Deploying it with `firebase deploy --only functions:workspace` never touches the functions above.

## Firestore rules and indexes

- The deployed rules and indexes matched `firestore.rules` and `firestore.indexes.json` in this repository; the only differences were formatting and ordering.
- The CRM's rules are kept above the `END OF CRM RULES` banner in `firestore.rules`. The workspace rules are added **below** it, and every one of them matches a `ws_*` collection. The same applies to `storage.rules` (`uploads/{workspaceId}/…`, `ydocs/…`, `versions/…`).
- Workspace indexes are added to the end of `firestore.indexes.json`. No CRM index was changed or reordered.

## CRM data model that the workspace relies on

- `organizations/{orgId}/users/{uid}`: CRM membership. The roles are `admin`, `manager` and `rep`; the statuses are `active`, `invited` and `inactive`.
- The organization is shared: `MUSTARD_WORKSPACE_ID`, `org_mustard` by default. Anyone who signs in joins it (`/api/auth/sync`).
- Custom claims `{ orgId, role }` are set by `/api/auth/sync`.

The workspace only **reads** the CRM membership document, on bootstrap. It never writes to a CRM collection (see `docs/crm-integration.md`).

## How to re-check before a deploy

```bash
firebase use mustardownbooks
firebase functions:list                     # CRM functions are unchanged; workspace ones are prefixed ws
firebase firestore:indexes > /tmp/indexes.json && diff <(jq -S . /tmp/indexes.json) <(jq -S . firestore.indexes.json)
git diff main -- firestore.rules storage.rules | grep '^-' | grep -v '^---'   # should print nothing
```
