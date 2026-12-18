// Smoke tests: the CRM rules above the workspace banner still behave.
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore';
import { U, fs, makeEnv, seed } from './helpers';

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await makeEnv();
});
afterAll(async () => {
  await env?.cleanup();
});
beforeEach(async () => {
  await seed(env);
});

describe('CRM rules unaffected', () => {
  it('active org member reads and writes contacts', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.crm), 'organizations/org_mustard/contacts/x')));
    await assertSucceeds(getDocs(collection(fs(env, U.crm), 'organizations/org_mustard/contacts')));
    await assertSucceeds(updateDoc(doc(fs(env, U.crm), 'organizations/org_mustard/contacts/x'), { name: 'Y' }));
    await assertSucceeds(getDoc(doc(fs(env, U.crm), 'organizations/org_mustard')));
  });

  it('non-members, suspended members and workspace-only users are denied', async () => {
    for (const uid of ['u_crm_suspended', U.alice, U.owner, null]) {
      await assertFails(getDoc(doc(fs(env, uid), 'organizations/org_mustard/contacts/x')));
      await assertFails(getDocs(collection(fs(env, uid), 'organizations/org_mustard/contacts')));
    }
  });

  it('tokens are server-only', async () => {
    await assertFails(getDoc(doc(fs(env, U.crm), `tokens/${U.crm}`)));
    await assertFails(setDoc(doc(fs(env, U.crm), `tokens/${U.crm}`), { accessToken: 'x' }));
  });

  it('a rep cannot promote themselves', async () => {
    await assertFails(updateDoc(doc(fs(env, U.crm), `organizations/org_mustard/users/${U.crm}`), { role: 'admin' }));
  });
});
