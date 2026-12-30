// The Gmail reader, run against a stand-in for Google: what it asks for, what it remembers, and what it refuses to miss.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fetchMails, fetchStrays, strayQuery, rangeQuery } from '../web/google.js';

const dir = new URL('../fixtures/mail-day/', import.meta.url);
const mails = readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
const b64 = (text) => Buffer.from(text).toString('base64url');
function standIn() {
  const calls = { lists: 0, gets: 0, peeks: 0, inAir: 0, most: 0 };
  globalThis.fetch = async (href) => {
    const url = new URL(href);
    calls.most = Math.max(calls.most, ++calls.inAir);
    await new Promise((r) => setTimeout(r, 5));
    calls.inAir--;
    const tail = url.pathname.split('/users/me/')[1];
    const reply = (data) => new Response(JSON.stringify(data), { status: 200 });
    if (tail === 'messages') {
      calls.lists++;
      const q = url.searchParams.get('q');
      const none = [...(q.match(/-\{([^}]*)\}/)?.[1] ?? '').matchAll(/subject:"([^"]+)"/g)].map((m) => m[1].toLowerCase());
      const froms = [...q.replace(/-\{[^}]*\}/, '').matchAll(/from:(\S+?)[\s}]/g)].map((m) => m[1].toLowerCase());
      return reply({ messages: mails.filter((m) => froms.includes(m.from) && (none.length ? !none.some((s) => m.subject.toLowerCase().includes(s)) : true)).map((m) => ({ id: m.id })) });
    }
    const m = mails.find((x) => x.id === tail.split('/')[1]);
    if (url.searchParams.get('format') === 'metadata') { calls.peeks++; return reply({ id: m.id, internalDate: String(Date.parse(m.date)), snippet: m.body.slice(0, 200), payload: { headers: [{ name: 'Subject', value: m.subject }] } }); }
    calls.gets++;
    return reply({ id: m.id, threadId: m.threadId, internalDate: String(Date.parse(m.date)), payload: { headers: [{ name: 'From', value: `<${m.from}>` }, { name: 'Subject', value: m.subject }], parts: [{ mimeType: 'text/plain', body: { data: b64(m.body) } }] } });
  };
  return calls;
}
function memory() {
  const kv = new Map();
  return { kv, get: async (k) => kv.get(k), getMany: async (keys) => new Map(keys.filter((k) => kv.has(k)).map((k) => [k, kv.get(k)])), set: async (k, v) => { kv.set(k, v); }, setMany: async (entries) => { for (const [k, v] of entries) kv.set(k, v); } };
}
// Cab receipts only: they carry a plain-text part, so no browser is needed to read them here.
const Q = rangeQuery('2026-11-11', '2026-11-15', ['noreply@uber.com']);

test('reader: a second visit reads nothing again, and returns exactly the same mails', async () => {
  const store = memory();
  const calls = standIn();
  const first = await fetchMails('t', Q, { store, settled: true });
  assert.ok(first.length === 3 && calls.gets === first.length && calls.lists === 1);
  assert.ok(calls.most <= 12, `at most 12 requests in the air, saw ${calls.most}`);
  const again = standIn();
  const second = await fetchMails(() => { throw new Error('no sign-in should be needed'); }, Q, { store, settled: true });
  assert.deepEqual([again.lists, again.gets], [0, 0]);
  assert.deepEqual(second, first);
});

test('reader: a search that can still gain mail is always asked again, but known mails are not re-read', async () => {
  const store = memory();
  standIn();
  const first = await fetchMails('t', Q, { store });
  const again = standIn();
  const second = await fetchMails('t', Q, { store });
  assert.deepEqual([again.lists, again.gets], [1, 0]);
  assert.deepEqual(second.map((m) => m.id), first.map((m) => m.id));
});

test('reader: a bank alert no parser reads is reported, and statements and offers are not', async () => {
  standIn();
  const strays = await fetchStrays('t', strayQuery('2026-11-11', '2026-11-15'));
  assert.deepEqual(strays.map((s) => s.subject), ['Alert : Update on your HDFC Bank Debit Card']);
});

test('reader: what the user points at is read before what was queued in advance', async () => {
  standIn();
  const order = [];
  const many = Array.from({ length: 12 }, (_, i) => `later${i}`);
  // 12 x 3 receipts queued in advance: 12 are already in the air (4 searches' worth), 24 wait. The clicked read arrives last
  // and must go ahead of everything still waiting.
  const later = many.map((name) => fetchMails('t', Q, { background: { rank: 4 } }).then(() => order.push(name)));
  const clicked = fetchMails('t', Q, { background: { rank: 0 } }).then(() => order.push('clicked'));
  await Promise.all([...later, clicked]);
  assert.ok(order.indexOf('clicked') <= 4, `clicked finished at position ${order.indexOf('clicked')} of ${order.length}: ${order}`);
});
