# Runbook: rolling out invite-only access, per-person contacts and the December 2026 security fixes

Nothing here is deployed yet. Do the steps in this order: the new Firestore rules hide every contact that has no `visibleTo` from everyone but admins.

## 1. Settings to check (Netlify and Cloud Functions)

| Variable | Why |
|---|---|
| `MUSTARD_ADMIN_EMAILS` | These addresses can always join, as admin. Keep at least one, so an admin can always get in. |
| `CRON_SECRET` | Now required as a header (`x-cron-secret`) by `/api/cron/sequence-tick`, `sequenceTickHttp` and `/api/webhooks/gmail`. It's no longer accepted in the URL. Update any scheduler that called these with `?key=`. Gmail push itself goes to the Pub/Sub-triggered function, so it's unaffected. |
| `TOKEN_ENCRYPTION_KEY` | Signs open and click tracking links. While it's set, new emails' links carry a signature, and unsigned requests for those emails are ignored. Emails sent before the rollout keep working. |

## 2. Backfill contact visibility

```bash
node scripts/backfill-contact-visibility.mjs            # dry run: prints counts
node scripts/backfill-contact-visibility.mjs --apply    # writes visibleTo = [ownerId]
# Contacts with no owner, or a deactivated one, can go to a named teammate instead of being admin-only:
node scripts/backfill-contact-visibility.mjs --apply --unowned=<uid>
```

The script is safe to run again: contacts that already have `visibleTo` are skipped.

## 3. Deploy

1. **Indexes:** `firebase deploy --only firestore:indexes`. This adds `contacts (visibleTo CONTAINS, createdAt DESC)`. Wait until it shows as built.
2. **App:** deploy the Next app to Netlify. Contacts it creates already include `visibleTo`.
3. **Functions:** `firebase deploy --only functions:default` for the CRM codebase (signed tracking links, visibleTo on imports, sender visibility check), and `firebase deploy --only functions:workspace` for the workspace codebase (adds `wsOnCrmUserWritten`).
4. **Rules:** `firebase deploy --only firestore:rules,storage`.

## 4. Check after deploying

- A rep sees only their own contacts and those shared with them. An admin sees everything.
- Signing in with an address that hasn't been invited shows "Mustard is invite-only…", and no member record is created.
- Deactivating someone on the Team page signs them out of the CRM and the workspace within about a minute. Their contacts move to the chosen teammate.
- Opening `/` lands on Docs & Workspace.

## Rolling back

Re-deploy the previous `firestore.rules`. The `visibleTo` field is harmless to the old rules, so the backfill doesn't need undoing.
