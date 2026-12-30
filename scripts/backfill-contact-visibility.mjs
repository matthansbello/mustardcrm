#!/usr/bin/env node
/**
 * One-time migration for per-person contacts (docs/decisions.md, ADR-021).
 *
 * Gives every contact that has no `visibleTo` yet the list `[ownerId]`, so it stays
 * visible to its owner (and admins) once the new Firestore rules are deployed. Run it
 * BEFORE deploying firestore.rules: until a contact has `visibleTo`, only admins can see
 * or edit it under the new rules.
 *
 *   node scripts/backfill-contact-visibility.mjs                       # dry run, prints counts
 *   node scripts/backfill-contact-visibility.mjs --apply               # writes
 *   node scripts/backfill-contact-visibility.mjs --apply --unowned=<uid>
 *       # contacts with no owner (or a removed owner) go to this teammate instead of
 *       # being admin-only
 *
 * Reads Firebase Admin credentials and MUSTARD_WORKSPACE_ID from .env.local.
 * Safe to run more than once: contacts that already have `visibleTo` are skipped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { cert, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const APPLY = process.argv.includes('--apply');
const UNOWNED = (process.argv.find((a) => a.startsWith('--unowned=')) || '').slice('--unowned='.length) || null;

loadEnvFile(path.resolve(process.cwd(), '.env.local'));

const ORG_ID = process.env.MUSTARD_WORKSPACE_ID || 'org_mustard';
const projectId = process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/^["']|["']$/g, '').replace(/\\n/g, '\n');
initializeApp({ credential: cert({ projectId, clientEmail: process.env.FIREBASE_CLIENT_EMAIL, privateKey }) });
const db = getFirestore();

async function main() {
  console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'}: per-person contact visibility in ${ORG_ID}\n`);
  const org = db.collection('organizations').doc(ORG_ID);
  const users = await org.collection('users').get();
  const active = new Set(users.docs.filter((d) => d.get('status') === 'active').map((d) => d.id));
  if (UNOWNED && !active.has(UNOWNED)) throw new Error(`--unowned=${UNOWNED} is not an active member of ${ORG_ID}.`);

  const counts = { total: 0, alreadyDone: 0, owned: 0, reassigned: 0, adminOnly: 0 };
  const writer = APPLY ? db.bulkWriter() : null;
  const contacts = await org.collection('contacts').get();
  for (const d of contacts.docs) {
    counts.total++;
    if (Array.isArray(d.get('visibleTo'))) {
      counts.alreadyDone++;
      continue;
    }
    let ownerId = String(d.get('ownerId') || '');
    if (!ownerId || !active.has(ownerId)) {
      if (UNOWNED) {
        ownerId = UNOWNED;
        counts.reassigned++;
      } else if (!ownerId) {
        counts.adminOnly++;
      } else {
        counts.owned++;
      }
    } else counts.owned++;
    // An empty owner can't satisfy the rules' "owner can see it" check, so such contacts
    // become admin-only until an admin assigns an owner.
    const data = ownerId ? { ownerId, visibleTo: [ownerId] } : { visibleTo: [] };
    if (writer) writer.set(d.ref, data, { merge: true });
  }
  if (writer) await writer.close();
  console.log(counts);
  if (!APPLY) console.log('\nNothing was written. Re-run with --apply.');
}

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(/^\s*([A-Z0-9_]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^\n#]*)/gm)) {
    const [, key, raw] = match;
    if (process.env[key] !== undefined) continue;
    process.env[key] = raw.trim().replace(/^"|"$/g, '');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
