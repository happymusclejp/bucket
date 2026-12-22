// 甘やかさないコーチの「1日の報告」を受け取り、Obsidian のコーチ日報へ1日1行で書く Worker。
// 仕組みは clf-quest-log と同じ。受け取ったら KV に置いて即返し、Vault への書き込みは Cron がまとめて行う。
// 同じ日付の行は置き換えるので、何回送られても1日1行になる。
// GET /v1/public だけは鍵なしで読める(ウィジェット用)。返すのは日付・連続回数・その日にやったか・次の種目の記号だけ。

const KINDS = { P: 'Push', U: 'Pull', L: 'Legs', W: '週末ラン' };
const STATES = { done: 'やった', plan: '休み(予定)', pain: '休み(痛み・体調)', skip: 'サボった', none: '未報告' };
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
const MARKER = '<!-- coach-log:end -->';
const MAX_BODY = 2048;

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/v1/public') {
      const latest = await env.LOG.get('latest', 'json');
      const body = latest ? { date: latest.date, streak: latest.streak, done: latest.done, next: latest.next ?? null } : { date: null, streak: 0, done: false, next: null };
      return new Response(JSON.stringify(body), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
      });
    }

    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: cors ? 204 : 403, headers: cors || {} });

    const reply = (status, body) => new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(cors || {}) },
    });

    if (!(await authorized(req, env))) return reply(401, { ok: false, error: 'unauthorized' });

    if (req.method === 'GET' && url.pathname === '/v1/ping') return reply(200, { ok: true });

    if (req.method === 'POST' && url.pathname === '/v1/sync') {
      try {
        return reply(200, { ok: true, ...(await runLocked(env)) });
      } catch (e) {
        return reply(502, { ok: false, error: String((e && e.message) || e).slice(0, 200) });
      }
    }

    const m = url.pathname.match(/^\/v1\/days\/(\d{4}-\d{2}-\d{2})$/);
    if (req.method === 'PUT' && m) {
      const raw = await req.text();
      if (raw.length > MAX_BODY) return reply(400, { ok: false, error: 'too large' });
      let body;
      try { body = JSON.parse(raw); } catch (e) { return reply(400, { ok: false, error: 'bad json' }); }
      const sum = validate(m[1], body);
      if (!sum) return reply(400, { ok: false, error: 'invalid summary' });

      const line = formatLine(sum);
      const prev = await env.LOG.get(`day:${sum.date}`, 'json');
      if (!prev || prev.line !== line) {
        await env.LOG.put(`day:${sum.date}`, JSON.stringify({ sum, line, at: Date.now() }));
        await env.LOG.put(`dirty:${sum.date}`, '1');
      }
      const latest = await env.LOG.get('latest', 'json');
      if (!latest || latest.date <= sum.date) {
        await env.LOG.put('latest', JSON.stringify({ date: sum.date, streak: sum.streak, done: sum.items.some((i) => i.s === 'done'), next: sum.next }));
      }
      return reply(200, { ok: true });
    }

    return reply(404, { ok: false, error: 'not found' });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runLocked(env).catch((e) => console.error('syncVault', e && e.message)));
  },
};

// Cron と手動実行が重なって同じ行を2回足さないための、ゆるいロック(KV なので完全ではない)
async function runLocked(env) {
  if (await env.LOG.get('lock')) return { skipped: 'busy' };
  await env.LOG.put('lock', '1', { expirationTtl: 120 });
  try {
    return await syncVault(env);
  } finally {
    await env.LOG.delete('lock');
  }
}

// ───────── 認証・CORS ─────────
async function authorized(req, env) {
  const h = req.headers.get('Authorization') || '';
  const got = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!got || !env.SYNC_TOKEN) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(got)),
    crypto.subtle.digest('SHA-256', enc.encode(env.SYNC_TOKEN)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin');
  if (!origin) return null;
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

// ───────── 入力チェックと1行の組み立て ─────────
// 自由な文章は受け付けない。種目・状態は決まった記号、数は範囲つきの整数か小数1桁だけ。
const isInt = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;

function jstToday() {
  return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
}
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

export function validate(date, b) {
  if (!b || typeof b !== 'object' || b.v !== 1 || b.date !== date) return null;
  if (Number.isNaN(Date.parse(date + 'T00:00:00Z'))) return null;
  const age = dayDiff(date, jstToday());
  if (age < -1 || age > 60) return null;
  if (!Array.isArray(b.items) || b.items.length > 4) return null;
  const items = [];
  for (const it of b.items) {
    if (!it || !KINDS[it.k] || !STATES[it.s] || typeof it.late !== 'boolean') return null;
    items.push({ k: it.k, s: it.s, late: it.late });
  }
  if (!isInt(b.clf, 0, 5000) || typeof b.clfDone !== 'boolean') return null;
  let w = null;
  if (b.w !== null && b.w !== undefined) {
    if (typeof b.w !== 'number' || !(b.w >= 40 && b.w <= 150) || Math.round(b.w * 10) !== b.w * 10) return null;
    w = b.w;
  }
  if (!isInt(b.streak, 0, 3650)) return null;
  const next = b.next ?? null;
  if (next !== null && !KINDS[next]) return null;
  return { date, items, clf: b.clf, clfDone: b.clfDone, w, streak: b.streak, next };
}

export function formatLine(s) {
  const wd = WEEK[new Date(s.date + 'T00:00:00Z').getUTCDay()];
  const parts = [`- ${s.date}(${wd})`];
  parts.push(s.items.length ? s.items.map((i) => `${KINDS[i.k]} ${STATES[i.s]}${i.late ? '(あとで報告)' : ''}`).join('・') : '練習なしの日');
  parts.push(s.clfDone ? (s.clf ? `CLF ${s.clf}問` : 'CLF やった') : 'CLF なし');
  parts.push(s.w === null ? '体重 -' : `体重${s.w.toFixed(1)}kg`);
  parts.push(`連続${s.streak}回`);
  return parts.join('｜');
}

// ───────── Vault への書き込み ─────────
const lineOf = (text, date) => {
  const m = text.match(new RegExp(`^- ${date}\\(.*$`, 'm'));
  return m ? m[0] : null;
};

export async function syncVault(env) {
  const listed = await env.LOG.list({ prefix: 'dirty:' });
  const dates = listed.keys.map((k) => k.name.slice(6)).sort();
  if (!dates.length) return { written: 0 };

  const vault = new Vault(env);
  await vault.open();
  let text = await vault.tool('get_note', { file_path: env.LOG_NOTE });
  if (!text.includes(MARKER)) throw new Error('log note or marker not found');

  const done = [];
  for (const date of dates) {
    const rec = await env.LOG.get(`day:${date}`, 'json');
    if (!rec) { await env.LOG.delete(`dirty:${date}`); continue; }
    const cur = lineOf(text, date);
    if (cur === rec.line) { done.push(rec); continue; }
    let oldStr, newStr;
    if (cur) {
      oldStr = cur; newStr = rec.line;
    } else {
      const later = [...text.matchAll(/^- (\d{4}-\d{2}-\d{2})\(.*$/gm)].find((x) => x[1] > date);
      oldStr = later ? later[0] : MARKER;
      newStr = `${rec.line}\n${oldStr}`;
    }
    try {
      await vault.tool('update_note', { file_title: env.LOG_NOTE, old_str: oldStr, new_str: newStr });
    } catch (e) {
      console.error('update_note', date, e && e.message);
      break;
    }
    text = text.replace(oldStr, newStr);
    done.push(rec);
  }

  const check = await vault.tool('get_note', { file_path: env.LOG_NOTE });
  let written = 0;
  for (const rec of done) {
    if (lineOf(check, rec.sum.date) !== rec.line) continue;
    const now = await env.LOG.get(`day:${rec.sum.date}`, 'json');
    if (now && now.line === rec.line) await env.LOG.delete(`dirty:${rec.sum.date}`);
    written++;
  }
  return { written };
}

// obsidian-rag の MCP(streamable HTTP)を、既存の obsidian-rag-proxy Worker 経由で呼ぶ小さなクライアント。
// workers.dev の Worker 同士は fetch で呼び合えないので、Service Binding(env.VAULT)を使う。
// X-Exclude-Private: 1 を付けて、private/ フォルダには触れないようにしている。
class Vault {
  constructor(env) {
    this.env = env;
    this.sid = null;
    this.seq = 0;
  }

  async rpc(method, params, notify = false) {
    const msg = { jsonrpc: '2.0', method };
    if (params !== undefined) msg.params = params;
    if (!notify) msg.id = ++this.seq;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'X-Exclude-Private': '1',
    };
    if (this.sid) headers['mcp-session-id'] = this.sid;
    const res = await this.env.VAULT.fetch(new Request(`https://obsidian-rag-proxy${this.env.VAULT_MCP_PATH}`, {
      method: 'POST', headers, body: JSON.stringify(msg),
    }));
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sid = sid;
    if (notify) {
      if (!res.ok) throw new Error(`MCP ${method}: HTTP ${res.status}`);
      return null;
    }
    if (!res.ok) throw new Error(`MCP ${method}: HTTP ${res.status}`);
    const body = await res.text();
    const data = (res.headers.get('content-type') || '').includes('text/event-stream')
      ? parseSse(body, msg.id)
      : JSON.parse(body);
    if (!data) throw new Error(`MCP ${method}: no response`);
    if (data.error) throw new Error(`MCP ${method}: ${data.error.message || 'error'}`);
    return data.result;
  }

  async open() {
    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'coach-log', version: '1.0.0' },
    });
    await this.rpc('notifications/initialized', undefined, true);
  }

  async tool(name, args) {
    const r = await this.rpc('tools/call', { name, arguments: args });
    const text = r && r.structuredContent && typeof r.structuredContent.result === 'string'
      ? r.structuredContent.result
      : ((r && r.content) || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (!r || r.isError) throw new Error(`${name}: ${text.slice(0, 200)}`);
    return text;
  }
}

function parseSse(body, id) {
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (!data) continue;
    try {
      const j = JSON.parse(data);
      if (j.id === id) return j;
    } catch (e) { /* 次のブロックを見る */ }
  }
  return null;
}
