import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { U, W, W2, as, makeEnv, seed } from './helpers';

let env: RulesTestEnvironment;

const BYTES = new Uint8Array([1, 2, 3, 4]);

beforeAll(async () => {
  env = await makeEnv({ storage: true });
});
afterAll(async () => {
  await env?.cleanup();
});
beforeEach(async () => {
  await seed(env);
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const s = ctx.storage();
    await s.ref(`uploads/${W}/pub/a.png`).put(BYTES, { contentType: 'image/png' });
    await s.ref(`uploads/${W}/private/a.png`).put(BYTES, { contentType: 'image/png' });
    await s.ref(`uploads/${W}/viewonly/a.png`).put(BYTES, { contentType: 'image/png' });
    await s.ref(`ydocs/${W}/pub.bin`).put(BYTES, { contentType: 'application/octet-stream' });
    await s.ref(`versions/${W}/pub/v1.bin`).put(BYTES, { contentType: 'application/octet-stream' });
  });
});

const st = (uid: string | null) => as(env, uid).storage();
// UploadTask is only thenable; wrap it so assertSucceeds/assertFails get a real Promise.
const upload = async (uid: string | null, path: string, contentType: string, data: Uint8Array = BYTES) => {
  await st(uid).ref(path).put(data, { contentType });
};
const read = (uid: string | null, path: string) => st(uid).ref(path).getMetadata();

describe('storage uploads/{ws}/{pageId}/{file}', () => {
  it('editors upload allowed types', async () => {
    await assertSucceeds(upload(U.bob, `uploads/${W}/pub/b.png`, 'image/png'));
    await assertSucceeds(upload(U.owner, `uploads/${W}/pub/c.pdf`, 'application/pdf'));
    await assertSucceeds(
      upload(U.alice, `uploads/${W}/private/d.docx`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    );
    await assertSucceeds(upload(U.gus, `uploads/${W}/guestedit/e.mp4`, 'video/mp4'));
    await assertSucceeds(upload(U.tina, `uploads/${W}/tspage/f.csv`, 'text/csv'));
  });

  it('readers can read; non-readers cannot', async () => {
    await assertSucceeds(read(U.bob, `uploads/${W}/pub/a.png`));
    await assertSucceeds(read(U.bob, `uploads/${W}/viewonly/a.png`));
    await assertSucceeds(read(U.alice, `uploads/${W}/private/a.png`));
    await assertFails(read(U.bob, `uploads/${W}/private/a.png`));
    await assertFails(read(U.gus, `uploads/${W}/pub/a.png`));
  });

  it('viewers cannot upload', async () => {
    await assertFails(upload(U.bob, `uploads/${W}/viewonly/b.png`, 'image/png'));
    await assertFails(upload(U.gus, `uploads/${W}/guestview/b.png`, 'image/png'));
    await assertFails(upload(U.bob, `uploads/${W}/private/b.png`, 'image/png'));
  });

  it('suspended / invited / non-members / unauthenticated denied', async () => {
    for (const uid of [U.sam, U.ivy, U.crm, U.eve, null]) {
      await assertFails(read(uid, `uploads/${W}/pub/a.png`));
      await assertFails(upload(uid, `uploads/${W}/pub/z.png`, 'image/png'));
    }
  });

  it('page from another workspace under this workspace prefix is denied', async () => {
    // eve owns w2page but is not a w1 member; alice is a w1 member but cannot see w2page.
    await assertFails(upload(U.eve, `uploads/${W}/w2page/x.png`, 'image/png'));
    await assertFails(upload(U.alice, `uploads/${W}/w2page/x.png`, 'image/png'));
    await assertSucceeds(upload(U.eve, `uploads/${W2}/w2page/x.png`, 'image/png'));
    // w1 page under the w2 prefix: eve is a w2 member but the page belongs to w1.
    await assertFails(upload(U.eve, `uploads/${W2}/pub/x.png`, 'image/png'));
    // Unknown page.
    await assertFails(upload(U.bob, `uploads/${W}/nope/x.png`, 'image/png'));
  });

  it('html / svg / js uploads are denied', async () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/javascript', 'text/javascript', 'application/xhtml+xml']) {
      await assertFails(upload(U.bob, `uploads/${W}/pub/x`, type));
    }
  });

  it('oversize (>= 50MB) is denied', async () => {
    await assertFails(upload(U.bob, `uploads/${W}/pub/big.zip`, 'application/zip', new Uint8Array(50 * 1024 * 1024)));
  });

  it('overwrite and delete are denied', async () => {
    await assertFails(upload(U.bob, `uploads/${W}/pub/a.png`, 'image/png'));
    await assertFails(st(U.owner).ref(`uploads/${W}/pub/a.png`).delete());
  });

  it('nested paths under uploads are denied', async () => {
    await assertFails(upload(U.bob, `uploads/${W}/pub/dir/x.png`, 'image/png'));
  });
});

describe('storage ydocs/ and versions/', () => {
  it('denied for everyone', async () => {
    for (const uid of [U.owner, U.admin, U.alice, null]) {
      await assertFails(read(uid, `ydocs/${W}/pub.bin`));
      await assertFails(read(uid, `versions/${W}/pub/v1.bin`));
      await assertFails(upload(uid, `ydocs/${W}/pub.bin`, 'application/octet-stream'));
      await assertFails(upload(uid, `versions/${W}/pub/v2.bin`, 'application/octet-stream'));
    }
  });
});

describe('storage CRM unaffected', () => {
  it('org member uploads an import; non-member cannot', async () => {
    await assertSucceeds(upload(U.crm, 'organizations/org_mustard/imports/a.csv', 'text/csv'));
    await assertFails(upload(U.alice, 'organizations/org_mustard/imports/a.csv', 'text/csv'));
  });
});

// Phase 4: meeting notes record audio into the page's upload folder.
describe('meeting recordings in Storage', () => {
  it('page editors can upload audio to the page folder; viewers and other pages cannot', async () => {
    await assertSucceeds(upload(U.bob, `uploads/${W}/pub/meeting.webm`, 'audio/webm;codecs=opus'));
    await assertSucceeds(upload(U.bob, `uploads/${W}/pub/meeting.m4a`, 'audio/mp4'));
    await assertFails(upload(U.bob, `uploads/${W}/viewonly/meeting.webm`, 'audio/webm'));
    await assertFails(upload(U.bob, `uploads/${W}/private/meeting.webm`, 'audio/webm'));
    await assertFails(upload(U.sam, `uploads/${W}/pub/meeting.webm`, 'audio/webm'));
  });
});
