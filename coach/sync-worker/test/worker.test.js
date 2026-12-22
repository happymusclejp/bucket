import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker, { validate, formatLine } from '../src/index.js';

// Cloudflare Workers にある crypto.subtle.timingSafeEqual を Node で代わりに用意する
crypto.subtle.timingSafeEqual ??= (a, b) => a.byteLength === b.byteLength && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const MARK = '<!-- coach-log:end -->';
function kv() {
  const m = new Map();
  return {
    m,
    async get(k, t) { const v = m.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    async list({ prefix }) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }; },
  };
}
function vault(note, up = true) {
  const box = { note };
  return {
    box,
    async fetch(req) {
      if (!box.up) return new Response('down', { status: 502 });
      const msg = JSON.parse(await req.text());
      if (!msg.id) return new Response('', { status: 202 });
      let result = {};
      if (msg.method === 'tools/call') {
        const { name, arguments: a } = msg.params;
        if (name === 'get_note') result = { content: [{ type: 'text', text: box.note }] };
        if (name === 'update_note') {
          if (!box.note.includes(a.old_str)) result = { isError: true, content: [{ type: 'text', text: 'not found' }] };
          else { box.note = box.note.replace(a.old_str, a.new_str); result = { content: [{ type: 'text', text: 'ok' }] }; }
        }
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }), { headers: { 'content-type': 'application/json', 'mcp-session-id': 's1' } });
    },
    set up(v) { box.up = v; },
  };
}
const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const env = (note) => { const v = vault(note); v.up = true; return { LOG: kv(), VAULT: v, SYNC_TOKEN: 'tok', VAULT_MCP_PATH: '/x/mcp', LOG_NOTE: 'n.md', ALLOWED_ORIGINS: 'https://happymusclejp.github.io' }; };
const put = (e, date, body, token = 'tok') => worker.fetch(new Request(`https://w/v1/days/${date}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, Origin: 'https://happymusclejp.github.io' }, body: JSON.stringify(body) }), e, {});
const sum = (date, extra = {}) => ({ v: 1, date, items: [{ k: 'P', s: 'done', late: false }], clf: 14, clfDone: true, w: 78.6, streak: 1, next: 'U', ...extra });

test('validate rejects free text and odd values', () => {
  const d = today();
  assert.ok(validate(d, sum(d)));
  assert.equal(validate(d, sum(d, { items: [{ k: 'X', s: 'done', late: false }] })), null);
  assert.equal(validate(d, sum(d, { items: [{ k: 'P', s: 'だるい', late: false }] })), null);
  assert.equal(validate(d, sum(d, { w: 78.65 })), null);
  assert.equal(validate(d, sum(d, { w: '78' })), null);
  assert.equal(validate(d, sum(d, { next: 'Z' })), null);
  assert.equal(validate(d, sum(d, { next: null })).next, null);
  assert.equal(validate(d, sum(d, { memo: 'x' })).w, 78.6);
  assert.equal(validate(addDays(d, -90), sum(addDays(d, -90))), null);
});

test('formatLine', () => {
  assert.equal(formatLine(validate('2026-12-22', sum('2026-12-22')) ?? { date: '2026-12-22', items: [{ k: 'P', s: 'done', late: false }], clf: 14, clfDone: true, w: 78.6, streak: 1 }), '- 2026-12-22(火)｜Push やった｜CLF 14問｜体重78.6kg｜連続1回');
});

test('auth, public read, write in order, overwrite, carry over when Mac is down', async () => {
  const d = today(), y = addDays(d, -1);
  const e = env(`# log\n\n${MARK}`);
  assert.equal((await put(e, d, sum(d), 'bad')).status, 401);
  assert.equal((await put(e, d, sum(d))).status, 200);
  assert.equal((await put(e, y, sum(y, { items: [{ k: 'W', s: 'skip', late: true }], w: null, clfDone: false, clf: 0, streak: 0 }))).status, 200);
  const pub = await (await worker.fetch(new Request('https://w/v1/public'), e, {})).json();
  assert.deepEqual(pub, { date: d, streak: 1, done: true, next: 'U' });
  e.VAULT.up = false;
  const w = (req) => worker.fetch(req, e, {});
  assert.equal((await w(new Request('https://w/v1/sync', { method: 'POST', headers: { Authorization: 'Bearer tok' } }))).status, 502);
  e.VAULT.up = true;
  const r = await (await w(new Request('https://w/v1/sync', { method: 'POST', headers: { Authorization: 'Bearer tok' } }))).json();
  assert.equal(r.written, 2);
  const lines = e.VAULT.box.note.split('\n').filter((l) => l.startsWith('- '));
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith(`- ${y}`) && lines[0].includes('週末ラン サボった(あとで報告)') && lines[0].includes('体重 -'));
  assert.ok(lines[1].startsWith(`- ${d}`));
  await put(e, d, sum(d, { w: 78.2, streak: 2 }));
  await w(new Request('https://w/v1/sync', { method: 'POST', headers: { Authorization: 'Bearer tok' } }));
  const after = e.VAULT.box.note.split('\n').filter((l) => l.startsWith(`- ${d}`));
  assert.equal(after.length, 1);
  assert.ok(after[0].includes('体重78.2kg') && after[0].includes('連続2回'));
  assert.ok(e.VAULT.box.note.trimEnd().endsWith(MARK));
});
