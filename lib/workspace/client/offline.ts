'use client';
/**
 * Saved copies of recently opened pages for offline reading (PWA, notionprd.md §9.3).
 *
 * IndexedDB database `mustard-offline`, store `pages`, keyed `${uid}:${pageId}`. Only the
 * signed-in person's entries are ever listed; other people's entries are deleted the next
 * time someone saves on this device, and everything is deleted on sign-out
 * (signOutUser → clearOfflineData). Read-only: nothing here is synced back.
 * CRM data is never saved: crm_link chips live in database views, which aren't copied.
 */
import {
  ALLOWED_TAGS,
  DROP_WITH_CONTENT,
  OFFLINE_MAX_HTML,
  entriesFor,
  isAllowedAttribute,
  isAllowedInput,
  isSafeUrl,
  offlineKey,
  planEviction,
  type OfflinePageEntry,
} from '@/lib/workspace/shared/offline/policy';

const DB_NAME = 'mustard-offline';
const STORE = 'pages';
/** y-indexeddb databases written by PageContentSync (lib/workspace/client/contentSync.ts). */
const YDOC_DB_PREFIX = 'mustard-ws:';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        t.oncomplete = () => {
          db.close();
          resolve(req ? req.result : undefined);
        };
        t.onerror = () => {
          db.close();
          reject(t.error);
        };
      })
  );
}

async function allEntries(): Promise<OfflinePageEntry[]> {
  return ((await tx<OfflinePageEntry[]>('readonly', (s) => s.getAll() as IDBRequest<OfflinePageEntry[]>)) || []) as OfflinePageEntry[];
}

/** Save (or refresh) one page's copy for `uid`, then evict per policy. */
export async function saveOfflinePage(entry: Omit<OfflinePageEntry, 'key' | 'savedAt'>): Promise<void> {
  if (!entry.uid || entry.html.length > OFFLINE_MAX_HTML) return;
  const full: OfflinePageEntry = { ...entry, key: offlineKey(entry.uid, entry.pageId), savedAt: Date.now() };
  await tx('readwrite', (s) => {
    s.put(full);
  });
  const evict = planEviction(await allEntries(), entry.uid);
  if (evict.length) await tx('readwrite', (s) => evict.forEach((k) => s.delete(k)));
}

export async function listOfflinePages(uid: string): Promise<OfflinePageEntry[]> {
  if (!uid) return [];
  return entriesFor(await allEntries(), uid);
}

export async function getOfflinePage(uid: string, pageId: string): Promise<OfflinePageEntry | undefined> {
  if (!uid) return undefined;
  const e = await tx<OfflinePageEntry>('readonly', (s) => s.get(offlineKey(uid, pageId)) as IDBRequest<OfflinePageEntry>);
  return e && e.uid === uid ? e : undefined;
}

/** Forget a page (e.g. access was revoked or it was deleted). */
export async function removeOfflinePage(uid: string, pageId: string): Promise<void> {
  await tx('readwrite', (s) => {
    s.delete(offlineKey(uid, pageId));
  }).catch(() => undefined);
}

/**
 * Sign-out: delete every saved copy and the local Yjs caches of page content, so the next
 * person on this device can't read them. (Edits made offline and never synced are lost;
 * PageContentSync flushes on unload, and signing out normally happens online.)
 */
export async function clearOfflineData(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const del = (name: string) =>
    new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  await del(DB_NAME);
  try {
    const dbs = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
    await Promise.all(dbs.filter((d) => d.name?.startsWith(YDOC_DB_PREFIX)).map((d) => del(d.name!)));
  } catch {
    // Older browsers can't list databases; the saved copies above are gone either way.
  }
  // Static assets in the service worker cache aren't user data and are kept.
}

/** Allowlist sanitiser (DOMParser) for saved HTML before it's rendered. */
export function sanitizeOfflineHtml(html: string): string {
  if (typeof DOMParser === 'undefined') return '';
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const walk = (node: Element) => {
    for (const child of [...node.children]) {
      const tag = child.tagName.toLowerCase();
      if (DROP_WITH_CONTENT.has(tag) || (tag === 'input' && !isAllowedInput(child.getAttribute('type')))) {
        child.remove();
        continue;
      }
      if (!ALLOWED_TAGS.has(tag)) {
        // Unknown wrapper: keep its content, drop the element.
        walk(child);
        child.replaceWith(...child.childNodes);
        continue;
      }
      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase();
        const ok =
          isAllowedAttribute(tag, name) && ((name !== 'href' && name !== 'src') || isSafeUrl(attr.value, name === 'src' ? 'src' : 'href'));
        if (!ok) child.removeAttribute(attr.name);
      }
      if (tag === 'a') {
        child.setAttribute('rel', 'noopener noreferrer');
        if (/^https?:/i.test(child.getAttribute('href') || '')) child.setAttribute('target', '_blank');
      }
      if (tag === 'input') child.setAttribute('disabled', '');
      walk(child);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
