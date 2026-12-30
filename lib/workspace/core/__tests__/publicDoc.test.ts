import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { sanitizePublicState } from '../publicDoc';

function el(name: string, attrs: Record<string, string>) {
  const e = new Y.XmlElement(name);
  Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
  return e;
}

function build() {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment('blocks');
  const para = new Y.XmlElement('paragraph');
  frag.insert(0, [para]);
  para.insert(0, [
    new Y.XmlText('Hi '),
    el('mention', { kind: 'user', id: 'uid_123', label: 'Ada' }),
    el('mention', { kind: 'page', id: 'secret_page', label: 'Salaries 2027' }),
    el('mention', { kind: 'page', id: 'pub_child', label: 'Public child' }),
  ]);
  frag.insert(1, [el('database', { databaseId: 'db_1' }), el('pageLink', { pageId: 'secret_page' }), el('pageLink', { pageId: 'pub_child' })]);
  return Y.encodeStateAsUpdate(doc);
}

function read(state: Uint8Array) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const frag = doc.getXmlFragment('blocks');
  const para = frag.get(0) as Y.XmlElement;
  const mentions = para.toArray().filter((n): n is Y.XmlElement => n instanceof Y.XmlElement).map((m) => m.getAttributes());
  const blocks = frag.toArray().slice(1).map((n) => (n as Y.XmlElement).getAttributes());
  return { mentions, blocks };
}

describe('sanitizePublicState', () => {
  const publicPageIds = new Set(['root', 'pub_child']);

  it('removes uids, private page titles, database ids and private page links', () => {
    const { mentions, blocks } = read(sanitizePublicState(build(), { publicPageIds }));
    expect(mentions[0]).toEqual({ kind: 'user', id: '', label: 'Ada' });
    expect(mentions[1]).toEqual({ kind: 'page', id: '', label: 'Page' });
    expect(mentions[2]).toEqual({ kind: 'page', id: 'pub_child', label: 'Public child' });
    expect(blocks[0]).toEqual({ databaseId: '' });
    expect(blocks[1]).toEqual({ pageId: '' });
    expect(blocks[2]).toEqual({ pageId: 'pub_child' });
  });

  it('can hide people names too', () => {
    const { mentions } = read(sanitizePublicState(build(), { publicPageIds, keepPeopleNames: false }));
    expect(mentions[0].label).toBe('someone');
  });

  it('leaves empty state alone and never contains the original secrets', () => {
    expect(sanitizePublicState(new Uint8Array(), { publicPageIds }).byteLength).toBe(0);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, sanitizePublicState(build(), { publicPageIds }));
    const json = JSON.stringify(doc.getXmlFragment('blocks').toJSON());
    expect(json).not.toContain('Salaries');
    expect(json).not.toContain('uid_123');
    expect(json).not.toContain('db_1');
  });

  it('the served bytes no longer contain the overwritten values', () => {
    const bytes = Buffer.from(sanitizePublicState(build(), { publicPageIds }));
    for (const secret of ['Salaries 2027', 'uid_123', 'db_1', 'secret_page']) expect(bytes.includes(Buffer.from(secret))).toBe(false);
  });
});
