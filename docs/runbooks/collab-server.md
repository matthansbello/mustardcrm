# Runbook: collab server (Hocuspocus on Cloud Run)

The collab server (`collab/`) relays live edits, cursors and selections between people editing the same page, and saves the merged document to Storage. **It is optional:** without it, pages save through `PUT /api/ws/pages/{id}/content` (ADR-005), and people see each other's changes after a save instead of as they type.

## What it needs

| Setting | Value |
|---|---|
| Runtime | Node 24, port `8080` (`PORT`) |
| Credentials | A service account with **Firestore read/write** and **Storage object admin** on the workspace bucket. On Cloud Run, attach it as the service identity and set nothing else (Application Default Credentials). Elsewhere, set `FIREBASE_SERVICE_ACCOUNT` (JSON) or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`. Keep these in Secret Manager. |
| `FIREBASE_PROJECT_ID` | e.g. `mustardownbooks` (falls back to `GOOGLE_CLOUD_PROJECT`) |
| `FIREBASE_STORAGE_BUCKET` | The bucket that holds `ydocs/` |
| `APP_URL`, `WS_EMAIL_ENABLED` | Same as the app: used in mention emails |
| Health check | `GET /health` → `{"ok":true,"documents":n,"connections":n}` |

The app needs **`NEXT_PUBLIC_COLLAB_URL=wss://<service-url>`** at build time to connect.

## Deploy (when approved, see open question B2)

```bash
# From the repository root: the image includes lib/workspace/{shared,core}.
gcloud builds submit --tag us-central1-docker.pkg.dev/PROJECT/ws/collab -f collab/Dockerfile .
gcloud run deploy ws-collab \
  --image us-central1-docker.pkg.dev/PROJECT/ws/collab \
  --region us-central1 --service-account ws-collab@PROJECT.iam.gserviceaccount.com \
  --set-env-vars FIREBASE_PROJECT_ID=PROJECT,FIREBASE_STORAGE_BUCKET=BUCKET,APP_URL=https://APP \
  --timeout 3600 --session-affinity --min-instances 0 --max-instances 1 \
  --allow-unauthenticated   # sockets authenticate with Firebase ID tokens themselves
```

- **`--max-instances 1`:** Hocuspocus keeps each open document in memory. With more than one instance, two people on the same page could land on different instances and only meet through Storage merges (no edits are lost, but live typing between them stops). To scale beyond one instance, add the Hocuspocus Redis extension first.
- **`--timeout 3600`:** WebSocket connections end at the request timeout. The client reconnects on its own.
- **`--min-instances 0`:** scales to zero when nobody is editing; the first connection then takes a few seconds and the client falls back to route saving meanwhile.

## Run locally

```bash
cd collab && npm install && npm run dev      # reads ../.env.local; listens on :1234 unless PORT is set
# then in .env.local: NEXT_PUBLIC_COLLAB_URL=ws://localhost:1234 and restart next dev
```

## How access works

1. The browser sends the user's Firebase ID token. The server verifies it with revocation checking.
2. The document name is the page id. The server loads the page and the member; the user needs view access, and an active membership in the page's workspace.
3. The connection is **read-only** unless the user can edit, and the page isn't trashed, archived or locked. Hocuspocus drops updates from read-only connections.
4. While a document is open, a Firestore listener on the page re-checks every connection. Anyone who lost access is disconnected with close code **4403** (the page shows "Your access to this page was removed."), and read-only flags follow locks.

## Troubleshooting

| Symptom | Check |
|---|---|
| Pages show "Saved" but no live cursors | `NEXT_PUBLIC_COLLAB_URL` missing from the app build, or the socket failed: the client falls back to route saving after 4 s. Look at the browser console and `GET /health`. |
| Every connection fails authentication (the page falls back to route saving) | ID token verification is failing: wrong project id, or the service account can't call Firebase Auth. Cloud Run logs show the rejected connections. |
| Edits not persisting | Storage permission on the bucket; look for `mergeIntoSnapshot` errors in Cloud Run logs. A `412` retry loop means heavy concurrent writes to one page and resolves itself. |
| Memory growth | `documents` in `/health` should drop as people leave (documents unload a few seconds after the last connection). |

## Rollback

Unset `NEXT_PUBLIC_COLLAB_URL` and redeploy the app. Everyone goes back to route saving with no data migration: both paths use the same Storage snapshot.
