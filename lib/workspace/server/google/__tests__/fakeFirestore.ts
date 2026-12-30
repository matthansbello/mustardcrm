/**
 * A tiny in-memory stand-in for the parts of the Admin Firestore API the Google modules use
 * (doc get/set/update/delete, equality/range where + limit, getAll, batch). Test-only.
 */
import type { Firestore } from 'firebase-admin/firestore';

type Data = Record<string, unknown>;
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function getPath(obj: Data, path: string[]): unknown {
  let cur: unknown = obj;
  for (const p of path) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Data)[p];
  }
  return cur;
}

function setPath(obj: Data, path: string[], value: unknown) {
  let cur = obj;
  for (const p of path.slice(0, -1)) {
    if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p] as Data;
  }
  cur[path[path.length - 1]] = clone(value);
}

function toSegments(field: unknown): string[] {
  if (typeof field === 'string') return field.split('.');
  const segs = (field as { segments?: string[] })?.segments;
  if (Array.isArray(segs)) return segs;
  throw new Error('bad field');
}

export class FakeFirestore {
  store = new Map<string, Data>();

  private snap(path: string) {
    const data = this.store.get(path);
    const id = path.split('/').pop()!;
    return {
      id,
      exists: data !== undefined,
      data: () => clone(data),
      get: (field: string) => (data ? getPath(data, field.split('.')) : undefined),
      ref: this.doc(path),
    };
  }

  doc(path: string) {
    const self = this;
    const id = path.split('/').pop()!;
    return {
      id,
      path,
      get: async () => self.snap(path),
      set: async (data: Data, opts?: { merge?: boolean }) => self.write(path, data, opts),
      update: async (...args: unknown[]) => self.update(path, args),
      delete: async () => void self.store.delete(path),
    };
  }

  write(path: string, data: Data, opts?: { merge?: boolean }) {
    if (opts?.merge && this.store.has(path)) {
      const cur = this.store.get(path)!;
      for (const [k, v] of Object.entries(data)) cur[k] = clone(v);
    } else this.store.set(path, clone(data));
  }

  update(path: string, args: unknown[]) {
    const cur = this.store.get(path);
    if (!cur) throw new Error(`No document to update: ${path}`);
    if (args.length === 1 && typeof args[0] === 'object' && !(args[0] as { segments?: unknown }).segments) {
      for (const [k, v] of Object.entries(args[0] as Data)) setPath(cur, k.split('.'), v);
      return;
    }
    for (let i = 0; i < args.length; i += 2) setPath(cur, toSegments(args[i]), args[i + 1]);
  }

  collection(name: string) {
    return this.query(name, []);
  }

  private query(name: string, filters: { field: string; op: string; value: unknown }[], max = Infinity) {
    const self = this;
    return {
      doc: (id?: string) => self.doc(`${name}/${id ?? Math.random().toString(36).slice(2)}`),
      where: (field: string, op: string, value: unknown) => self.query(name, [...filters, { field, op, value }], max),
      limit: (n: number) => self.query(name, filters, n),
      select: () => self.query(name, filters, max),
      orderBy: () => self.query(name, filters, max),
      get: async () => {
        const docs = [...self.store.keys()]
          .filter((p) => p.startsWith(`${name}/`) && p.split('/').length === 2)
          .filter((p) =>
            filters.every((f) => {
              const v = getPath(self.store.get(p)!, f.field.split('.'));
              if (f.op === '==') return v === f.value;
              if (f.op === '<') return v !== undefined && v !== null && (v as string) < (f.value as string);
              if (f.op === 'array-contains') return Array.isArray(v) && v.includes(f.value);
              throw new Error(`op ${f.op}`);
            })
          )
          .slice(0, max)
          .map((p) => self.snap(p));
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
    };
  }

  async getAll(...refs: { path: string }[]) {
    return refs.map((r) => this.snap(r.path));
  }

  batch() {
    const ops: (() => void)[] = [];
    return {
      set: (ref: { path: string }, data: Data, opts?: { merge?: boolean }) => void ops.push(() => this.write(ref.path, data, opts)),
      update: (ref: { path: string }, ...args: unknown[]) => void ops.push(() => this.update(ref.path, args)),
      delete: (ref: { path: string }) => void ops.push(() => void this.store.delete(ref.path)),
      commit: async () => ops.forEach((op) => op()),
    };
  }

  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const b = this.batch();
    const tx = { get: async (ref: { path: string }) => this.snap(ref.path), set: b.set, update: b.update, delete: b.delete };
    const out = await fn(tx);
    await b.commit();
    return out;
  }

  get(path: string): Data | undefined {
    return clone(this.store.get(path));
  }

  asFirestore(): Firestore {
    // The fake implements only what the code under test calls.
    return this as unknown as Firestore;
  }
}

/** Route fetch calls to handlers by "METHOD url-prefix"; records every call. */
export function fetchRouter(routes: Record<string, (url: URL, init: RequestInit) => unknown | Promise<unknown>>) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const impl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init.method || 'GET').toUpperCase();
    let body: unknown = init.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        // form or raw
      }
    }
    calls.push({ method, url: url.toString(), body });
    const key = Object.keys(routes)
      .filter((k) => {
        const [m, prefix] = k.split(' ');
        return m === method && `${url.origin}${url.pathname}`.startsWith(prefix);
      })
      .sort((a, b) => b.length - a.length)[0];
    if (!key) return new Response(JSON.stringify({ error: { message: `no route for ${method} ${url}` } }), { status: 404 });
    const out = await routes[key](url, init);
    if (out instanceof Response) return out;
    return new Response(out === undefined ? null : JSON.stringify(out), { status: out === undefined ? 204 : 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { impl, calls };
}
