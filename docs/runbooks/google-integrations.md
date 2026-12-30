# Runbook: Google integrations (Mustard Workspace, Phase 3)

Covers notionprd.md §3.5 / §8.3: per-member Google connection with incremental authorisation,
Calendar two-way sync for date properties, Drive embeds/attachments/export, Google Doc import,
Sheets import and scheduled export, Gmail "send as email", Google Chat webhooks and Directory
autocomplete.

Code: `lib/workspace/server/google/**` (shared logic, also bundled into Cloud Functions),
`app/api/ws/integrations/google/**` (routes), `functions-workspace/src/google.ts` (triggers and
schedules), `components/workspace/integrations/**` (UI), settings page
`/w/{workspaceId}/settings/integrations`.

## 1. Google Cloud project

Use the same Cloud project and OAuth client as the CRM's Gmail connection
(`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`).

1. **Enable APIs** (APIs & Services → Library): Google Calendar API, Google Drive API, Google Docs
   API, Google Sheets API, Gmail API, People API (Directory search), Google Picker API, Cloud Key
   Management Service (KMS) API. Admin SDK is *not* needed.
2. **OAuth consent screen**: if MustardHQ uses Google Workspace, set the user type to **Internal**.
   Internal apps skip Google's verification for sensitive/restricted scopes and only Workspace
   accounts in the organisation can connect. (External would need app verification for
   `gmail.send`, `calendar.events` and `spreadsheets`.) Add every scope in §3 to the consent
   screen's scope list.
3. **OAuth client → Authorised redirect URIs**: add one per environment (the CRM's existing
   `/api/auth/google/callback` stays as is):
   - `http://localhost:3000/api/ws/integrations/google/callback`
   - `https://<staging-domain>/api/ws/integrations/google/callback`
   - `https://<production-domain>/api/ws/integrations/google/callback`

   The redirect URI is the request's own origin + that path. `WS_GOOGLE_REDIRECT_URI` overrides
   it only when it is on the same origin.
   **Authorised JavaScript origins** (needed by Google Picker): each app origin above.
4. **Picker API key** (APIs & Services → Credentials → Create API key): restrict it to the
   *Google Picker API* and to HTTP referrers `https://<domain>/*` (plus `http://localhost:3000/*`
   for development). Put it in `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` — it is public by design.
   `GOOGLE_PICKER_APP_ID` is the Cloud project *number*; it defaults to the numeric prefix of the
   OAuth client id, so set it only if that doesn't match.

## 2. Refresh-token encryption (required)

Refresh tokens are stored only in `ws_secrets_oauth/{uid}_google` (server-only by
firestore.rules), always encrypted. Connecting is **refused** when neither option below is set —
there is no plaintext fallback.

### Option A — Cloud KMS (preferred for production)

```bash
gcloud kms keyrings create mustard-workspace --location=global
gcloud kms keys create oauth-tokens --keyring=mustard-workspace --location=global \
  --purpose=encryption --rotation-period=90d --next-rotation-time=$(date -u -v+90d +%Y-%m-%dT%H:%M:%SZ)
```

Grant **Cloud KMS CryptoKey Encrypter/Decrypter** (`roles/cloudkms.cryptoKeyEncrypterDecrypter`)
on that key to:

- the service account the Next.js server's firebase-admin uses (the one in
  `FIREBASE_SERVICE_ACCOUNT*`/ADC), and
- the Cloud Functions runtime service account (default
  `<project-number>-compute@developer.gserviceaccount.com`, or the one configured for
  functions-workspace).

```bash
gcloud kms keys add-iam-policy-binding oauth-tokens --keyring=mustard-workspace --location=global \
  --member=serviceAccount:<sa-email> --role=roles/cloudkms.cryptoKeyEncrypterDecrypter
```

Set `WS_KMS_KEY_NAME=projects/<project>/locations/global/keyRings/mustard-workspace/cryptoKeys/oauth-tokens`
in both the Next.js environment and `functions-workspace/.env`. Key rotation is transparent
(KMS decrypts with whichever version encrypted the token). Each ciphertext is bound to its
document path as additional authenticated data.

### Option B — AES-256-GCM key

```bash
openssl rand -base64 32
```

Set the output as `WS_TOKEN_ENC_KEY` in the Next.js environment and as a Secret Manager secret
for functions (`firebase functions:secrets:set WS_TOKEN_ENC_KEY`). The key must decode to exactly
32 bytes. Rotating it invalidates stored tokens (members reconnect), so prefer KMS.

### OAuth `state` signing

`state` is HMAC-signed and bound to a one-time nonce in an httpOnly, SameSite=Lax cookie scoped
to `/api/ws/integrations/google` (15-minute expiry). The HMAC key comes from
`WS_OAUTH_STATE_SECRET` (recommended, ≥ 16 chars, `openssl rand -base64 32`), falling back to
`TOKEN_ENCRYPTION_KEY` (already set for the CRM) or `WS_TOKEN_ENC_KEY`.

## 3. Scopes per feature (incremental authorisation)

Each feature asks only for its own scopes, with `include_granted_scopes=true` and
`access_type=offline`; `prompt=consent` is sent only when there is no refresh token yet. Every
request also includes `openid` and `userinfo.email` (to show the connected account).

| Feature (settings toggle) | Scopes |
| --- | --- |
| Calendar | `https://www.googleapis.com/auth/calendar.events`, `https://www.googleapis.com/auth/calendar.readonly` |
| Drive (embeds, attach, export, Doc import) | `https://www.googleapis.com/auth/drive.file` |
| Sheets (import, scheduled export) | `https://www.googleapis.com/auth/spreadsheets`, `https://www.googleapis.com/auth/drive.file` |
| Gmail (send page/row as email) | `https://www.googleapis.com/auth/gmail.send` |
| Directory (people autocomplete; workspace admins) | `https://www.googleapis.com/auth/directory.readonly` |

`drive.file` only covers files the member picks with Google Picker or that Mustard created, so
importing a pasted Doc link works only for files previously opened through the picker. The
Picker receives a short-lived access token down-scoped to `drive.file`; no other token reaches
the browser.

Disconnect (Settings → Integrations) revokes the token at Google, deletes the secret and marks
`ws_integrations/{uid}_google` as `revoked`. Turning off a single feature only stops using it
(Google has no per-scope revocation).

## 4. Calendar push notifications (two-way sync)

Calendar → row changes arrive via `events.watch` push channels. Google only delivers to an
HTTPS URL on a **domain verified for the Cloud project**:

1. Verify the domain in Google Search Console (DNS TXT record) with an owner account of the
   Cloud project.
2. APIs & Services → Domain verification → Add domain.
3. Set `WS_CALENDAR_WEBHOOK_URL` to one of:
   - `https://<domain>/api/ws/integrations/google/calendar/notify` (the Next.js route), or
   - the `wsCalendarNotify` function URL behind your domain (e.g. a Firebase Hosting rewrite
     `/api/ws/calendar-notify` → `wsCalendarNotify`). Raw `cloudfunctions.net`/`run.app` URLs
     can't be domain-verified, so use a rewrite.

   Default when unset: `APP_URL` + the Next.js route path. When no public HTTPS address is
   available (e.g. localhost), sync falls back to "nightly" for Calendar-side changes and the UI
   says so; row → Calendar still works.

Each channel has a random token; only its SHA-256 hash is stored in `ws_calendar_channels`. The
receiver checks the channel id, the `X-Goog-Channel-Token` (constant-time hash compare) and
`X-Goog-Resource-ID`, ignores the body, and then pulls changes with `events.list` + `syncToken`.
Channels last ≤ 7 days; `wsCalendarRenewChannels` (every 6 h) replaces those expiring within
36 h. `wsCalendarNightlyResync` (02:30 workspace time) re-pushes drifted rows and pulls anything
missed.

Sync configuration is authoritative server-side (`ws_secrets_integrations/calendarSync_{databaseId}_{propertyId}`),
written only by `POST /api/ws/integrations/google/calendar-sync` after an edit-access check. The
`syncToGoogleCalendar` field on the date property is a display copy; a client-forged flag is
ignored.

## 5. Environment variables

Next.js (`.env.local` / hosting env):

| Variable | Required | Notes |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | yes | existing CRM OAuth client |
| `WS_KMS_KEY_NAME` *or* `WS_TOKEN_ENC_KEY` | yes (one) | §2 |
| `WS_OAUTH_STATE_SECRET` | recommended | falls back to `TOKEN_ENCRYPTION_KEY` |
| `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` | for Drive/Sheets picking | §1.4 |
| `GOOGLE_PICKER_APP_ID` | optional | Cloud project number |
| `WS_GOOGLE_REDIRECT_URI` | optional | same-origin override |
| `WS_CALENDAR_WEBHOOK_URL` | for live two-way sync | §4 |
| `APP_URL` (or `NEXT_PUBLIC_APP_URL`) | yes in prod | links in events, emails, Sheets |

Cloud Functions (`functions-workspace/.env`, loaded at deploy): `GOOGLE_CLIENT_ID`, `APP_URL`,
`WS_KMS_KEY_NAME` (if using KMS), `WS_CALENDAR_WEBHOOK_URL`. Secrets:

```bash
firebase functions:secrets:set GOOGLE_CLIENT_SECRET
firebase functions:secrets:set WS_TOKEN_ENC_KEY   # only without KMS
```

Functions: `wsGoogleCalendarRowSync`, `wsGoogleCalendarSyncConfig`, `wsCalendarNotify`,
`wsCalendarRenewChannels`, `wsCalendarNightlyResync`, `wsSheetsScheduledExport`
(region us-central1).

## 6. Testing in staging

Use a staging Firebase project + staging Cloud project (or the same OAuth client with the
staging redirect URI added). Check with two accounts: an editor (A) and a member (B).

1. **Configuration**: open `/w/{id}/settings/integrations`. The page shows warnings if OAuth,
   encryption or Picker isn't configured. With neither KMS nor `WS_TOKEN_ENC_KEY`, "Connect"
   must fail with "encryption not configured".
2. **Connect incrementally**: A turns on Calendar → Google consent lists only Calendar scopes.
   Then Drive → consent lists only `drive.file` and keeps Calendar. In Firestore, confirm
   `ws_secrets_oauth/{uid}_google` holds `refreshToken: { alg: 'kms' | 'aes-256-gcm', ciphertext, … }`
   and no readable token; confirm a client SDK read of it is denied.
3. **State/nonce**: replay a callback URL in another browser → redirected with
   `google=error&reason=session_mismatch`.
4. **Calendar row → event**: in a database with a date property, open the property menu → Google
   Calendar sync → pick a calendar, direction two-way, invite assignees. Within ~30 s rows with
   dates appear as events (description links back). Change a row's date → event moves; clear the
   date or delete the row → event deleted.
5. **Calendar → row**: move the event in Google Calendar → row date updates within ~60 s
   (status "live"), or after the nightly resync when push isn't available. The row's history
   shows the `google-calendar` actor. Check function logs for `wsCalendarNotify`.
6. **Forged notification**: `curl -X POST <notify-url> -H 'X-Goog-Channel-ID: <id>' -H 'X-Goog-Channel-Token: wrong'`
   → 403; unknown channel → 404.
7. **Drive**: `/drive` slash item (after the block is registered) → picker → embed card +
   preview. Page menu → Export to Google Drive (Doc and PDF) → file opens in Drive.
8. **Docs import**: Import from Google → pick a Doc with headings, lists, a table, an image and
   links → page created with matching blocks; images are copied to Storage.
9. **Sheets**: import a tab → preview shows detected types (dates, numbers, checkboxes,
   selects) → database created. View menu → Export to Google Sheets → "Export now" fills the
   tab; hourly schedule updates it.
10. **Gmail**: page menu → Send as email → recipient receives the page rendered as HTML from
    A's Gmail address.
11. **Chat webhooks**: Settings → Integrations → add a webhook (URL must be
    `https://chat.googleapis.com/v1/spaces/…/messages?key=…&token=…`) → Test posts a message. Confirm
    `ws_chat_webhooks/{id}` holds no URL (it's in `ws_secrets_integrations/{id}`).
12. **Disconnect**: Disconnect Google → token revoked (myaccount.google.com/permissions no longer
    lists the app), secret deleted, status `revoked`; calendar syncs owned by A show "owner not
    connected" errors instead of failing silently.

## 7. Troubleshooting

- `redirect_uri_mismatch`: add the exact `{origin}/api/ws/integrations/google/callback` to the
  OAuth client.
- "Reconnect Google" / status `error`: Google returned `invalid_grant` (revoked, password reset,
  Workspace admin policy, or a Testing-mode External app's 7-day token expiry).
- KMS `PERMISSION_DENIED`: the server/functions service account lacks
  `roles/cloudkms.cryptoKeyEncrypterDecrypter` on the key, or the KMS API is disabled.
- Push channel creation fails with `push.webhookUrlUnauthorized`: the domain isn't verified for
  the project (§4); sync continues in nightly mode.
- Picker shows "The API developer key is invalid": key restrictions don't include the Picker API
  or the current referrer.
