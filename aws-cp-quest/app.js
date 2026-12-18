(() => {
  'use strict';

  const DATA = window.CLF_DATA;
  const DOMAINS = DATA.domains;
  const QUESTIONS = DATA.questions;
  const CARDS = DATA.cards;
  const TERMS = DATA.terms;

  const STORE_KEY = 'clf-c02-quest-v1';
  const DAILY_GOAL = 20;
  const QUEST_SIZE = 10;
  // 模試の出題数はドメインの配点(24/30/34/12%)どおり。本番は65問/90分、ミニはそれを20問に縮めたもの
  const MOCKS = {
    mini: { label: 'ミニ模試', counts: { 1: 5, 2: 6, 3: 7, 4: 2 }, minutes: 28, bonus: 30 },
    full: { label: '本番模試', counts: { 1: 16, 2: 19, 3: 22, 4: 8 }, minutes: 90, bonus: 80 },
  };
  const SPEED_SECONDS = 60;
  // 学習プラン。試験日から逆算した4つの期間(試験日を変えると全体がずれる)
  const PLAN_EXAM_DEFAULT = '2027-01-31';
  const PHASES = [
    { name: '基礎と主要サービス', from: -47, to: -31, kind: 'seen', ds: [1, 3], goal: 'D1・D3の問題をひととおり解く' },
    { name: 'セキュリティ・料金・サポート', from: -30, to: -21, kind: 'seen', ds: [2, 4], goal: 'D2・D4の問題をひととおり解く' },
    { name: '総復習と問題演習', from: -20, to: -11, kind: 'ready', ds: [1, 2, 3, 4], start: 0.6, target: 0.8, goal: '合格準備度を80%まで上げる' },
    { name: '模試と弱点つぶし', from: -10, to: -1, kind: 'mock', target: 3, goal: '本番模試を3回、700点以上を目指す' },
  ];
  const KEYS = 'ABCD';

  const TITLES = [
    [1, 'Free Tier'], [3, 'On-Demand'], [5, 'Spot Hunter'], [8, 'Reserved'],
    [12, 'Savings Plan'], [16, 'Well-Architected'], [20, 'Cloud Practitioner'],
  ];

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const pct = (x) => Math.round(x * 100);

  // ───────── 実行環境 ─────────
  // Artifact の中(iframe)では Service Worker やホーム画面への追加が使えないので、単体で開いたときだけ有効にする
  const inFrame = (() => { try { return window.top !== window; } catch (e) { return true; } })();
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const showInstallTip = isIOS && !isStandalone && !inFrame;

  // ───────── 保存データ ─────────
  // 今日の記録。n: 解いた数(タイピング含む)、qn: 4択の回答数、c: 4択の正解数、d: ドメイン番号 → [回答数, 正解数]
  const freshToday = (date) => ({ date, n: 0, qn: 0, c: 0, d: {} });
  const blank = () => ({
    xp: 0,
    answered: 0,
    q: {},        // 問題ID → { n: 回答数, c: 正解数, last: 直近の正誤(1/0), w: 不正解数 }
    cards: {},    // サービス名 → 1 (覚えた)
    terms: {},    // 用語 → 1 (覚えた)
    typing: {},   // サービス名 → { box, due, seen, miss } (思い出しタイピングの覚え具合)
    streak: { last: null, days: 0 },
    today: freshToday(null),
    badges: {},
    best: { speed: 0, mock: 0, full: 0, combo: 0, tcpm: 0 },
    plan: { exam: PLAN_EXAM_DEFAULT, full: 0, day: null }, // 学習プラン: 試験日、本番模試を解いた回数、その日の始めの解いた問題数
  });

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const s = Object.assign(blank(), JSON.parse(raw));
        s.best = Object.assign(blank().best, s.best);
        s.terms = s.terms || {};
        s.typing = s.typing || {};
        s.plan = Object.assign(blank().plan, s.plan);
        s.today = Object.assign(freshToday(null), s.today);
        return s;
      }
    } catch (e) { /* 保存領域が使えない環境ではメモリ上だけで動かす */ }
    return blank();
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch (e) { /* 同上 */ }
    syncStage();
  }

  let S = load();

  // ───────── 日付・連続日数 ─────────
  const ymd = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayDiff = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);

  // ───────── 連続学習日数 ─────────
  // 連続日数の計算はここだけで行う。ほかの画面やバッジは streakInfo() / streakNow() を読むだけにして、
  // 将来ウィジェットなどへ書き出すときも streakInfo() の結果をそのまま渡せるようにしておく。
  function streakBump(t = ymd()) {
    if (S.streak.last === t) return;
    S.streak.days = S.streak.last && dayDiff(S.streak.last, t) === 1 ? S.streak.days + 1 : 1;
    S.streak.last = t;
  }
  // days: いまの連続日数(昨日まで続いていて今日まだなら途切れていない扱い)、last: 最後に学習した日、today: 今日もう学習したか
  function streakInfo() {
    const t = ymd();
    const alive = S.streak.last && dayDiff(S.streak.last, t) <= 1;
    return { days: alive ? S.streak.days : 0, last: S.streak.last, today: S.streak.last === t };
  }
  const streakNow = () => streakInfo().days;

  function touchDay() {
    const t = ymd();
    if (S.today.date !== t) S.today = freshToday(t);
    streakBump(t);
  }
  const todayCount = () => (S.today.date === ymd() ? S.today.n : 0);

  // ───────── レベル・XP ─────────
  function levelOf(xp) {
    let lv = 1, need = 80, rest = xp;
    while (rest >= need) { rest -= need; lv++; need = 80 + 40 * (lv - 1); }
    return { lv, cur: rest, need };
  }
  const titleOf = (lv) => TITLES.filter(([l]) => l <= lv).pop()[1];
  const nextTitle = (lv) => TITLES.find(([l]) => l > lv);

  function addXP(n) {
    if (n <= 0) return;
    const before = levelOf(S.xp).lv;
    S.xp += n;
    const after = levelOf(S.xp).lv;
    if (after > before) {
      toast(`レベルアップ！ Lv.${after}「${titleOf(after)}」`, 'gold');
      confetti();
    }
    renderTop();
  }

  // ───────── 成績 ─────────
  function record(q, ok) {
    planDay();
    touchDay();
    const r = S.q[q.id] || (S.q[q.id] = { n: 0, c: 0, last: 0, w: 0 });
    r.n++;
    if (ok) { r.c++; r.last = 1; } else { r.last = 0; r.w++; }
    S.answered++;
    S.today.n++;
    S.today.qn++;
    if (ok) S.today.c++;
    const dd = S.today.d[q.d] || (S.today.d[q.d] = [0, 0]);
    dd[0]++;
    if (ok) dd[1]++;
  }

  function domainStats(d) {
    const qs = QUESTIONS.filter((q) => q.d === d);
    let seen = 0, mastered = 0, n = 0, c = 0;
    for (const q of qs) {
      const r = S.q[q.id];
      if (!r) continue;
      seen++; n += r.n; c += r.c;
      if (r.last) mastered++;
    }
    return { total: qs.length, seen, mastered, acc: n ? c / n : null };
  }
  // 各ドメインの「直近で正解している問題の割合」を配点で重み付け
  const readinessParts = () => DOMAINS.map((d) => {
    const st = domainStats(d.id);
    return { d, share: (d.weight / 100) * (st.mastered / st.total) };
  });
  const readiness = () => readinessParts().reduce((s, p) => s + p.share, 0);
  const weakList = () => QUESTIONS
    .filter((q) => S.q[q.id] && !S.q[q.id].last)
    .sort((a, b) => S.q[b.id].w - S.q[a.id].w);
  // ───────── 学習プラン ─────────
  const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
  const md = (s) => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
  const seenIn = (ds) => QUESTIONS.filter((q) => ds.includes(q.d) && S.q[q.id]).length;
  const totalIn = (ds) => QUESTIONS.filter((q) => ds.includes(q.d)).length;

  // その日の始めに解いていた問題数を記録しておき、「今日のノルマ」の計算に使う
  function planDay() {
    const t = ymd();
    if (S.plan.day && S.plan.day.date === t) return;
    S.plan.day = { date: t, seen: Object.fromEntries(DOMAINS.map((d) => [d.id, seenIn([d.id])])) };
  }
  const seenAtStart = (ds) => ds.reduce((s, d) => s + ((S.plan.day && S.plan.day.seen[d]) || 0), 0);

  // 各期間の、今日の時点での進み具合
  function planNow() {
    planDay();
    const t = ymd(), exam = S.plan.exam;
    const phases = PHASES.map((p) => {
      const from = addDays(exam, p.from), to = addDays(exam, p.to);
      const days = dayDiff(from, to) + 1;
      const state = t < from ? 'next' : t > to ? 'done' : 'now';
      // 昨日までに終わっている予定の割合(今日の分は「今日のノルマ」で表示する)
      const frac = Math.min(Math.max(dayDiff(from, t) / days, 0), 1);
      const left = Math.max(dayDiff(t, to) + 1, 0);
      const r = { ...p, fromDate: from, toDate: to, state, frac, left };
      if (p.kind === 'seen') {
        r.total = totalIn(p.ds); r.actual = seenIn(p.ds); r.expect = Math.round(r.total * frac);
        r.met = r.actual >= r.total;
        const rest = r.total - seenAtStart(p.ds);
        r.quota = state === 'now' && rest > 0 ? Math.ceil(rest / left) : 0;
        r.doneToday = r.actual - seenAtStart(p.ds);
      } else if (p.kind === 'ready') {
        r.actual = readiness(); r.expect = p.start + (p.target - p.start) * frac;
        r.met = r.actual >= p.target;
      } else {
        r.actual = S.plan.full; r.expect = Math.floor(p.target * frac);
        r.met = r.actual >= p.target && S.best.full >= 700;
      }
      return r;
    });
    const cur = phases.find((p) => p.state === 'now') || null;
    // 終わった期間で解き残した問題は「遅れ」に数える
    const leftover = phases.filter((p) => p.kind === 'seen' && p.state === 'done' && !p.met).reduce((s, p) => s + p.total - p.actual, 0);
    return { phases, cur, leftover, examIn: dayDiff(t, exam), started: t >= phases[0].fromDate };
  }

  // 予定より進んでいるか遅れているかを一言で
  function planVerdict(P) {
    const { cur, leftover } = P;
    if (P.examIn < 0) return { tone: '', text: '試験日を過ぎました。お疲れさまでした' };
    if (P.examIn === 0) return { tone: 'good', text: '今日は試験日です。落ち着いていきましょう' };
    if (!P.started) {
      const pre = seenIn([1, 2, 3, 4]);
      return { tone: pre ? 'good' : '', text: pre ? `プラン開始前に ${pre} 問を先取りしています` : `プランは ${md(P.phases[0].fromDate)} から始まります` };
    }
    if (!cur) return { tone: '', text: '試験前日です。苦手復習で最後の確認を' };
    const tail = leftover ? `。前の期間の解き残しが ${leftover} 問あります` : '';
    if (cur.kind === 'seen') {
      const diff = cur.actual - cur.expect - leftover;
      if (diff >= 5) return { tone: 'good', text: `予定より ${diff} 問進んでいます` };
      if (diff <= -5) return { tone: 'bad', text: `予定より ${-diff} 問遅れています${tail}` };
      return { tone: 'good', text: `予定どおりです${tail}` };
    }
    if (cur.kind === 'ready') {
      const diff = Math.round((cur.actual - cur.expect) * 100);
      if (diff >= 3) return { tone: 'good', text: `合格準備度が予定より ${diff} ポイント高いです${tail}` };
      if (diff <= -3 || leftover) return { tone: 'bad', text: diff <= -3 ? `合格準備度が予定より ${-diff} ポイント低いです${tail}` : `準備度は予定どおりです${tail}` };
      return { tone: 'good', text: '合格準備度は予定どおりです' };
    }
    const behind = cur.expect - cur.actual;
    if (behind > 0) return { tone: 'bad', text: `本番模試が予定より ${behind} 回少ないです${tail}` };
    return { tone: leftover ? 'bad' : 'good', text: `本番模試は予定どおりです${tail}` };
  }

  function planHtml() {
    const P = planNow();
    const v = planVerdict(P);
    const cur = P.cur;
    let todo = '';
    if (cur && cur.kind === 'seen') {
      todo = cur.met
        ? `<p class="plan-todo">この期間の問題はすべて解きました。正解できなかった問題を苦手復習で解き直しておきましょう。</p>
           <button type="button" class="btn sm" data-action="review">苦手復習</button>`
        : `<p class="plan-todo">今日のペース：まだ解いていない問題を <b class="mono">${cur.quota}</b> 問(今日 <b class="mono">${Math.max(cur.doneToday, 0)}</b> 問済み・残り ${cur.left} 日)</p>
           <button type="button" class="btn primary sm" data-action="plan-quest">${esc(cur.ds.map((d) => DOMAINS[d - 1].code).join('・'))}から10問</button>`;
    } else if (cur && cur.kind === 'ready') {
      todo = `<p class="plan-todo">今日のペース：苦手復習とミニ模試で、直近で正解した問題を増やしましょう(残り ${cur.left} 日)</p>
        <div class="plan-btns"><button type="button" class="btn primary sm" data-action="review">苦手復習</button><button type="button" class="btn sm" data-action="mock">ミニ模試</button></div>`;
    } else if (cur && cur.kind === 'mock') {
      todo = `<p class="plan-todo">今日のペース：本番模試 ${S.plan.full}/${cur.target} 回・ベスト ${S.best.full || '—'} 点。模試のあとは苦手復習で見直しを(残り ${cur.left} 日)</p>
        <div class="plan-btns"><button type="button" class="btn primary sm" data-action="full">本番模試</button><button type="button" class="btn sm" data-action="review">苦手復習</button></div>`;
    }
    const bar = (p) => {
      if (p.kind === 'seen') return { now: p.actual / p.total, exp: p.expect / p.total, txt: `${p.actual}/${p.total} 問` };
      if (p.kind === 'ready') return { now: Math.min(p.actual / p.target, 1), exp: p.expect / p.target, txt: `準備度 ${pct(p.actual)}%` };
      return { now: Math.min(p.actual / p.target, 1), exp: p.expect / p.target, txt: `模試 ${p.actual}/${p.target} 回` };
    };
    return `
      <section class="panel plan" aria-label="学習プラン">
        <div class="panel-head"><h2>学習プラン</h2><span class="mono">${P.examIn > 0 ? `試験まで ${P.examIn} 日` : P.examIn === 0 ? '試験当日' : '試験終了'}</span></div>
        <p class="plan-verdict ${v.tone}">${esc(v.text)}</p>
        ${todo}
        <ol class="plan-list">
          ${P.phases.map((p) => {
            const b = bar(p);
            const tag = p.met ? '達成' : p.state === 'now' ? 'いま' : p.state === 'done' ? '期間終了' : '';
            return `<li class="plan-row ${p.state}">
              <div class="plan-top"><span class="plan-name">${esc(p.name)}</span>${tag ? `<span class="plan-tag ${p.met ? 'ok' : p.state}">${tag}</span>` : ''}</div>
              <p class="dsub mono">${md(p.fromDate)}〜${md(p.toDate)}・${esc(p.goal)}</p>
              <div class="plan-bar" aria-label="${esc(b.txt)}"><i style="width:${pct(Math.min(b.now, 1))}%"></i>${p.state === 'now' ? `<span class="plan-exp" style="left:${pct(Math.min(b.exp, 1))}%"></span>` : ''}</div>
              <p class="dsub mono">${esc(b.txt)}${p.state === 'now' ? ' ・縦線は昨日までの予定' : ''}</p>
            </li>`;
          }).join('')}
        </ol>
        <label class="plan-exam note">試験日 <input type="date" id="exam-date" value="${esc(S.plan.exam)}"></label>
      </section>`;
  }

  // 単語帳のデッキ。覚えたかどうかはデッキごとに別の保存先に記録する
  const DECKS = {
    cards: { title: 'サービス単語帳', list: CARDS, store: () => S.cards, nameLabel: 'サービス', descLabel: 'どんなサービス？' },
    terms: { title: '用語カード', list: TERMS, store: () => S.terms, nameLabel: '用語', descLabel: 'どういう意味？' },
  };
  const knownIn = (key) => { const st = DECKS[key].store(); return DECKS[key].list.filter((c) => st[c.n]).length; };
  const knownCards = () => knownIn('cards');

  // ───────── バッジ ─────────
  const BADGES = [
    { id: 'first', mark: '1st', name: 'はじめの一歩', desc: 'はじめて問題に回答', test: () => S.answered >= 1 },
    { id: 'q100', mark: '100', name: '100問ノック', desc: '累計100問に回答', test: () => S.answered >= 100 },
    { id: 'q500', mark: '500', name: '500問ノック', desc: '累計500問に回答', test: () => S.answered >= 500 },
    { id: 'combo10', mark: 'x10', name: '10コンボ', desc: '10問連続で正解', test: () => S.best.combo >= 10 },
    { id: 'streak3', mark: '3d', name: '三日坊主卒業', desc: '3日連続で学習', test: () => streakNow() >= 3 },
    { id: 'streak7', mark: '7d', name: '1週間皆勤', desc: '7日連続で学習', test: () => streakNow() >= 7 },
    ...DOMAINS.map((d) => ({
      id: 'dom' + d.id, mark: d.code, name: `${d.code} 制覇`, desc: `${d.name}の全問に正解`,
      test: () => { const st = domainStats(d.id); return st.mastered === st.total; },
    })),
    { id: 'mock700', mark: '700', name: '合格ライン突破', desc: 'ミニ模試で700点以上', test: () => S.best.mock >= 700 },
    { id: 'mock900', mark: '900', name: '余裕の合格圏', desc: 'ミニ模試で900点以上', test: () => S.best.mock >= 900 },
    { id: 'full700', mark: '65', name: '本番リハーサル', desc: '本番模試で700点以上', test: () => S.best.full >= 700 },
    { id: 'full850', mark: '850', name: '本番も怖くない', desc: '本番模試で850点以上', test: () => S.best.full >= 850 },
    { id: 'speed15', mark: '15', name: '早押し名人', desc: '早押しで15問以上正解', test: () => S.best.speed >= 15 },
    { id: 'cards30', mark: '30', name: 'カードコレクター', desc: 'サービス単語帳で30枚を覚えた', test: () => knownCards() >= 30 },
    { id: 'cardsAll', mark: 'ALL', name: 'サービス図鑑', desc: 'サービス単語帳をすべて覚えた', test: () => knownCards() === CARDS.length },
    { id: 'type10', mark: 'T③', name: '思い出し見習い', desc: '思い出しタイピングで10枚をノーヒントで打てた', test: () => CARDS.filter((c) => typeState(c).box >= 3).length >= 10 },
    { id: 'type30', mark: '7d', name: '記憶の定着', desc: '思い出しタイピングで30枚が1週間後も打てた', test: () => CARDS.filter((c) => typeState(c).box >= 5).length >= 30 },
    { id: 'terms30', mark: 'T30', name: '用語マスター', desc: '用語カードで30枚を覚えた', test: () => knownIn('terms') >= 30 },
  ];

  function checkBadges() {
    let changed = false;
    for (const b of BADGES) {
      if (!S.badges[b.id] && b.test()) {
        S.badges[b.id] = ymd();
        toast(`バッジ獲得：${b.name}`, 'gold');
        changed = true;
      }
    }
    if (changed) save();
  }

  // ───────── 画面切り替え ─────────
  const SCREENS = ['home', 'quiz', 'result', 'speed', 'cards', 'typing'];
  function show(id) {
    stopTimers();
    for (const s of SCREENS) $('#' + s).hidden = s !== id;
    if (id === 'home') renderHome();
    renderTop();
    window.scrollTo(0, 0);
  }

  function renderTop() {
    const L = levelOf(S.xp);
    $('#top-stats').innerHTML =
      `<span class="pill">今日 <b class="mono">${Math.min(todayCount(), 999)}/${DAILY_GOAL}</b></span>` +
      `<span class="pill lv">Lv.${L.lv}</span>`;
  }

  // ───────── ホーム ─────────
  const ICONS = {
    mock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9.5 2.5h5"/></svg>',
    speed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>',
    cards: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="6" width="13" height="15" rx="2"/><path d="M8 3h11a2 2 0 0 1 2 2v13"/></svg>',
    full: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>',
    terms: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5M9 8h6"/></svg>',
    typing: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/></svg>',
    review: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/></svg>',
  };

  function renderHome() {
    const L = levelOf(S.xp);
    const nt = nextTitle(L.lv);
    const td = todayCount();
    const goal = Math.min(td / DAILY_GOAL, 1);
    const C = 2 * Math.PI * 32;
    const weak = weakList().length;
    const ready = readiness();
    const parts = readinessParts();

    $('#home').innerHTML = `
      <section class="idcard" aria-label="プレイヤー">
        <div class="id-head"><span class="eyebrow">Practitioner ID</span><span class="mono">累計 ${S.answered} 問</span></div>
        <div class="id-main">
          <div class="id-lv"><span class="id-lv-label">LV</span><span class="id-lv-num">${L.lv}</span></div>
          <div class="id-who">
            <p class="id-title">${esc(titleOf(L.lv))}</p>
            <p class="id-arn mono">arn:clf-c02:quest::player/lv-${L.lv}</p>
          </div>
        </div>
        <div class="xpbar" role="progressbar" aria-label="次のレベルまで" aria-valuemin="0" aria-valuemax="${L.need}" aria-valuenow="${L.cur}"><i style="width:${pct(L.cur / L.need)}%"></i></div>
        <div class="id-foot mono"><span>${L.cur} / ${L.need} XP</span><span>${nt ? `Lv.${nt[0]} で「${esc(nt[1])}」` : '称号コンプリート'}</span></div>
      </section>

      <section class="panel today" aria-label="今日の学習">
        <div class="ring">
          <svg width="78" height="78" viewBox="0 0 78 78" aria-hidden="true">
            <circle class="ring-bg" cx="39" cy="39" r="32" fill="none" stroke-width="7"/>
            <circle class="ring-fg" cx="39" cy="39" r="32" fill="none" stroke-width="7" stroke-linecap="round" ${td ? '' : 'stroke-opacity="0"'} stroke-dasharray="${(goal * C).toFixed(1)} ${C.toFixed(1)}"/>
          </svg>
          <div class="ring-text"><b>${Math.min(td, 99)}</b><span>/ ${DAILY_GOAL}問</span></div>
        </div>
        <div class="today-info">
          <div class="today-line">
            <span>連続 <b class="mono">${streakNow()}</b> 日</span>
            <span>${td >= DAILY_GOAL ? '今日の目標クリア' : `目標まであと <b class="mono">${DAILY_GOAL - td}</b> 問`}</span>
          </div>
          <button type="button" class="btn primary block" data-action="quest" data-d="0">ミックス10問で始める</button>
        </div>
      </section>

      ${planHtml()}

      <section class="modes" aria-label="モード">
        ${(() => {
          const ts = typeStats();
          return `<button type="button" class="mode mode-wide" data-action="typing">
          ${ICONS.typing}<span class="mode-name">思い出しタイピング</span>
          <span class="mode-desc">シナリオを読んでサービス名を思い出して打つ。わからなければ頭文字ヒント → 写して覚える。間をあけて復習が回ってきます</span>
          <span class="mode-stat mono">${ts.due ? `今日の復習 ${ts.due} 枚・` : ''}定着 ${ts.solid} / ${CARDS.length}・未学習 ${ts.fresh}</span>
        </button>`;
        })()}
        <button type="button" class="mode" data-action="mock">
          ${ICONS.mock}<span class="mode-name">ミニ模試</span>
          <span class="mode-desc">20問・28分。本番の配点どおりに出題</span>
          <span class="mode-stat mono">ベスト ${S.best.mock || '—'}</span>
        </button>
        <button type="button" class="mode" data-action="full">
          ${ICONS.full}<span class="mode-name">本番模試</span>
          <span class="mode-desc">65問・90分。本番と同じボリュームで通し練習</span>
          <span class="mode-stat mono">ベスト ${S.best.full || '—'}</span>
        </button>
        <button type="button" class="mode" data-action="speed">
          ${ICONS.speed}<span class="mode-name">サービス早押し</span>
          <span class="mode-desc">60秒で何問当てられる？</span>
          <span class="mode-stat mono">ベスト ${S.best.speed} 問</span>
        </button>
        <button type="button" class="mode" data-action="cards" data-deck="cards">
          ${ICONS.cards}<span class="mode-name">サービス単語帳</span>
          <span class="mode-desc">めくって覚える${CARDS.length}サービス</span>
          <span class="mode-stat mono">覚えた ${knownCards()} / ${CARDS.length}</span>
        </button>
        <button type="button" class="mode" data-action="cards" data-deck="terms">
          ${ICONS.terms}<span class="mode-name">用語カード</span>
          <span class="mode-desc">RTOやSCPなど試験に出る用語${TERMS.length}個</span>
          <span class="mode-stat mono">覚えた ${knownIn('terms')} / ${TERMS.length}</span>
        </button>
        <button type="button" class="mode" data-action="review" ${weak ? '' : 'disabled'}>
          ${ICONS.review}<span class="mode-name">苦手復習</span>
          <span class="mode-desc">${weak ? '最後にまちがえた問題だけを解き直す' : '間違えた問題があるとここに出ます'}</span>
          <span class="mode-stat mono">${weak} 問</span>
        </button>
      </section>

      <section class="panel" aria-label="合格準備度">
        <div class="panel-head"><h2>合格準備度</h2><span class="ready-num">${pct(ready)}<small>%</small></span></div>
        <div class="stack" aria-hidden="true">
          ${parts.map((p) => `<i style="width:${(p.share * 100).toFixed(2)}%; --dc: var(--d${p.d.id})"></i>`).join('')}
          <span class="mark"><span>目安 70%</span></span>
        </div>
        <p class="note">各ドメインで直近に正解している問題の割合を、試験の配点で重み付けしたアプリ内の目安です。</p>
        <div class="drows">
          ${DOMAINS.map((d) => {
            const st = domainStats(d.id);
            return `
            <div class="drow" style="--dc: var(--d${d.id})">
              <span class="dcode">${d.code}<small>${d.weight}%</small></span>
              <div class="dinfo">
                <p class="dname">${esc(d.name)}</p>
                <p class="dsub mono">正解済み ${st.mastered}/${st.total}・正答率 ${st.acc === null ? '—' : pct(st.acc) + '%'}</p>
                <div class="dbar"><i style="width:${pct(st.mastered / st.total)}%"></i></div>
              </div>
              <button type="button" class="btn sm" data-action="quest" data-d="${d.id}">10問</button>
            </div>`;
          }).join('')}
        </div>
      </section>

      <section class="panel" aria-label="バッジ">
        <div class="panel-head"><h2>バッジ</h2><span class="mono">${Object.keys(S.badges).length} / ${BADGES.length}</span></div>
        <ul class="badges">
          ${BADGES.map((b) => `
            <li class="badge ${S.badges[b.id] ? 'on' : ''}">
              <span class="hex">${esc(b.mark)}</span>
              <span class="badge-name">${esc(b.name)}</span>
              <span class="badge-desc">${esc(b.desc)}</span>
            </li>`).join('')}
        </ul>
      </section>

      <details class="panel exam">
        <summary>CLF-C02 試験メモ</summary>
        <dl>
          <dt>問題数</dt><dd>65問(採点対象50問＋採点対象外15問)</dd>
          <dt>試験時間</dt><dd>90分</dd>
          <dt>合格ライン</dt><dd>700点(100〜1,000点のスケールスコア)</dd>
          <dt>出題形式</dt><dd>択一選択・複数選択</dd>
          <dt>配点</dt><dd>${DOMAINS.map((d) => `${d.code} ${esc(d.name)} ${d.weight}%`).join('<br>')}</dd>
        </dl>
        <p class="note">このアプリの収録数：問題 ${QUESTIONS.length}問(${DOMAINS.map((d) => `${d.code} ${QUESTIONS.filter((q) => q.d === d.id).length}`).join('・')})、サービスカード ${CARDS.length}枚、用語カード ${TERMS.length}枚。</p>
        <p class="note">受験料・試験ガイドの最新版は AWS 認定の公式ページで確認してください。</p>
      </details>

      ${showInstallTip ? `
      <p class="panel install-tip">iPhone では、Safari の<b>共有ボタン →「ホーム画面に追加」</b>でアプリとして使えます。オフラインでも動きます。学習記録はホーム画面のアプリ側に別で保存されるので、最初からアプリで始めるのがおすすめです。</p>` : ''}

      ${syncHtml()}

      <div class="home-foot">
        <span>${syncOn() ? '記録はこのブラウザに保存し、1日のまとめだけを連携先へ送ります。' : '記録はこのブラウザの中だけに保存されます。'}</span>
        <span id="reset-area"><button type="button" class="link" data-action="reset">学習記録をリセット</button></span>
      </div>`;
  }

  // ───────── 出題 (クエスト・模試・復習) ─────────
  let run = null;

  function pickQuest(pool, n) {
    // 未回答 → 不正解のまま → 正解済み の順に出やすくする
    return pool
      .map((q) => {
        const r = S.q[q.id];
        const base = !r ? 0 : r.last ? 2 : 0.5;
        return { q, k: base + Math.random() * 1.2 };
      })
      .sort((a, b) => a.k - b.k)
      .slice(0, n)
      .map((x) => x.q);
  }

  function begin(spec) {
    let qs, label;
    if (spec.mode === 'quest') {
      const pool = spec.ds ? QUESTIONS.filter((q) => spec.ds.includes(q.d))
        : spec.d ? QUESTIONS.filter((q) => q.d === spec.d) : QUESTIONS;
      qs = pickQuest(pool, QUEST_SIZE);
      label = spec.ds ? `プラン：${spec.label}` : spec.d ? `${DOMAINS[spec.d - 1].code} ${DOMAINS[spec.d - 1].name}` : 'ミックス10問';
    } else if (spec.mode === 'mock') {
      const m = MOCKS[spec.size];
      qs = shuffle(Object.entries(m.counts).flatMap(([d, n]) => shuffle(QUESTIONS.filter((q) => q.d === +d)).slice(0, n)));
      label = m.label;
    } else {
      qs = weakList().slice(0, QUEST_SIZE);
      label = '苦手復習';
      if (!qs.length) { toast('復習する問題はありません'); show('home'); return; }
    }
    show('quiz');
    run = {
      spec, label,
      items: qs.map((q) => ({ q, order: shuffle(q.o.map((_, i) => i)), picked: new Set(), done: false, ok: false })),
      i: 0, combo: 0, maxCombo: 0, xp: 0, timeout: false,
    };
    const timer = $('#q-timer');
    timer.hidden = spec.mode !== 'mock';
    if (spec.mode === 'mock') {
      run.deadline = Date.now() + MOCKS[spec.size].minutes * 60000;
      run.timer = setInterval(tickMock, 1000);
      tickMock();
    }
    disarmQuit();
    renderQ();
  }

  function tickMock() {
    const left = Math.max(0, run.deadline - Date.now());
    const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    const el = $('#q-timer');
    el.textContent = `${m}:${String(s).padStart(2, '0')}`;
    el.classList.toggle('low', left < 3 * 60000);
    if (left <= 0) { run.timeout = true; finish(); }
  }

  const correctKeys = (it) => it.order.map((oi, k) => (it.q.a.includes(oi) ? k : -1)).filter((k) => k >= 0);

  function renderQ() {
    const it = run.items[run.i];
    const q = it.q;
    const dom = DOMAINS[q.d - 1];
    const need = q.a.length;
    $('#q-mode').textContent = run.label;
    $('#q-count').textContent = `${run.i + 1} / ${run.items.length}`;
    $('#q-progress').style.width = `${(run.i / run.items.length) * 100}%`;
    const combo = $('#q-combo');
    combo.hidden = run.spec.mode === 'mock' || run.combo < 2;
    combo.textContent = `${run.combo} コンボ`;
    $('#q-meta').innerHTML =
      `<span class="dtag" style="--dc: var(--d${q.d})">${dom.code} ${esc(dom.name)}</span>` +
      (need > 1 ? `<span class="multi">${need}つ選択</span>` : '');
    $('#q-text').textContent = q.q;
    $('#q-opts').innerHTML = it.order.map((oi, k) =>
      `<button type="button" class="opt" data-action="pick" data-k="${k}" aria-pressed="false">` +
      `<span class="key">${KEYS[k]}</span><span class="otext">${esc(q.o[oi])}</span></button>`).join('');
    $('#q-feedback').hidden = true;
    updateSubmit();
  }

  function updateSubmit() {
    const it = run.items[run.i];
    const last = run.i === run.items.length - 1;
    const btn = $('#q-submit');
    if (it.done) {
      btn.textContent = last ? '結果を見る' : '次の問題へ';
      btn.disabled = false;
    } else {
      btn.textContent = run.spec.mode === 'mock' ? (last ? '回答して採点' : '回答して次へ') : '回答する';
      btn.disabled = it.picked.size !== it.q.a.length;
    }
  }

  function pick(k) {
    const it = run.items[run.i];
    if (it.done || k >= it.order.length) return;
    const need = it.q.a.length;
    if (need === 1) {
      it.picked = new Set([k]);
    } else if (it.picked.has(k)) {
      it.picked.delete(k);
    } else {
      if (it.picked.size >= need) it.picked.delete(it.picked.values().next().value);
      it.picked.add(k);
    }
    document.querySelectorAll('#q-opts .opt').forEach((b, i) => b.setAttribute('aria-pressed', String(it.picked.has(i))));
    updateSubmit();
  }

  function submit() {
    const it = run.items[run.i];
    if (it.done) { next(); return; }
    if (it.picked.size !== it.q.a.length) return;

    const ck = correctKeys(it);
    const ok = ck.every((k) => it.picked.has(k));
    it.ok = ok;
    it.done = true;
    record(it.q, ok);
    if (ok) {
      run.combo++;
      run.maxCombo = Math.max(run.maxCombo, run.combo);
      S.best.combo = Math.max(S.best.combo, run.combo);
    } else {
      run.combo = 0;
    }

    if (run.spec.mode === 'mock') { save(); next(); return; }

    const gain = ok ? 10 + Math.min(run.combo - 1, 5) * 2 : 2;
    run.xp += gain;
    addXP(gain);

    document.querySelectorAll('#q-opts .opt').forEach((b, k) => {
      b.disabled = true;
      if (ck.includes(k)) b.classList.add('is-correct');
      else if (it.picked.has(k)) b.classList.add('is-wrong');
    });
    const fb = $('#q-feedback');
    fb.className = 'feedback ' + (ok ? 'ok' : 'ng');
    fb.innerHTML =
      `<p class="fb-head">${ok ? `正解 <span class="mono">+${gain} XP</span>` : `不正解　正解は ${ck.map((k) => KEYS[k]).join('・')}`}</p>` +
      `<p class="fb-exp">${esc(it.q.e)}</p>`;
    fb.hidden = false;
    const combo = $('#q-combo');
    combo.hidden = run.combo < 2;
    combo.textContent = `${run.combo} コンボ`;

    save();
    checkBadges();
    updateSubmit();
    $('#q-submit').focus({ preventScroll: true });
    fb.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function next() {
    if (run.i < run.items.length - 1) {
      run.i++;
      renderQ();
      window.scrollTo(0, 0);
    } else {
      finish();
    }
  }

  function finish() {
    stopTimers();
    const items = run.items;
    const correct = items.filter((it) => it.ok).length;
    if (run.spec.mode === 'mock') {
      const score = Math.round((correct / items.length) * 1000);
      run.score = score;
      const bestKey = run.spec.size === 'full' ? 'full' : 'mock';
      if (run.spec.size === 'full') S.plan.full++;
      S.best[bestKey] = Math.max(S.best[bestKey], score);
      const gain = correct * 8 + (run.timeout ? 0 : MOCKS[run.spec.size].bonus);
      run.xp += gain;
      addXP(gain);
      if (score >= 700) confetti();
    } else if (correct === items.length && items.length >= QUEST_SIZE) {
      run.xp += 30;
      addXP(30);
      confetti();
    }
    save();
    checkBadges();
    renderResult();
  }

  function renderResult() {
    const items = run.items;
    const total = items.length;
    const correct = items.filter((it) => it.ok).length;
    let html = `<p class="eyebrow">${esc(run.label)}${run.timeout ? '・時間切れ' : ''}</p>`;

    if (run.spec.mode === 'mock') {
      const pass = run.score >= 700;
      html += `
        <div class="score"><span class="score-num">${run.score}</span><span class="score-of">/ 1000 (目安)</span></div>
        <p class="verdict ${pass ? 'pass' : 'fail'}">${pass ? '合格ライン 700 をクリア' : `合格ライン 700 まであと ${700 - run.score}`}</p>
        <div class="breakdown">
          ${DOMAINS.map((d) => {
            const its = items.filter((it) => it.q.d === d.id);
            const c = its.filter((it) => it.ok).length;
            return `<div class="bd-row" style="--dc: var(--d${d.id})">
              <span class="dcode">${d.code}</span><span>${esc(d.name)}</span><span class="mono">${c}/${its.length}</span>
              <span></span><div class="dbar"><i style="width:${its.length ? pct(c / its.length) : 0}%"></i></div>
            </div>`;
          }).join('')}
        </div>
        <p class="note">スコアは正答率を1000点満点に換算した目安です。本番のスケールスコアとは計算方法が異なります。</p>`;
    } else {
      html += `<div class="score"><span class="score-num">${correct}</span><span class="score-of">/ ${total} 問正解</span></div>`;
    }
    html += `<p class="result-sub mono">+${run.xp} XP・最大 ${run.maxCombo} コンボ</p>`;

    const wrong = items.filter((it) => !it.ok);
    if (wrong.length) {
      html += `<div class="review"><h3>見直し(${wrong.length}問)</h3>` + wrong.map((it) => `
        <details>
          <summary>${esc(it.q.q)}</summary>
          ${it.done ? '' : '<p class="note">未回答</p>'}
          <p class="rv-ans">正解：${it.q.a.map((a) => esc(it.q.o[a])).join(' / ')}</p>
          <p>${esc(it.q.e)}</p>
        </details>`).join('') + '</div>';
    } else {
      html += '<p class="verdict pass">全問正解！ ボーナス +30 XP</p>';
    }
    html += `<div class="actions">
      <button type="button" class="btn primary" data-action="again">もう一回</button>
      <button type="button" class="btn" data-action="home">ホームへ</button>
    </div>`;
    $('#result-body').innerHTML = html;
    for (const s of SCREENS) $('#' + s).hidden = s !== 'result';
    renderTop();
    window.scrollTo(0, 0);
  }

  // 「やめる」は2回押しで確定(ダイアログが使えない環境向け)
  let quitTimer = null;
  function quitQuiz() {
    const btn = $('#q-quit');
    if (btn.classList.contains('armed')) { disarmQuit(); show('home'); return; }
    btn.classList.add('armed');
    btn.textContent = 'もう一度押すと終了';
    quitTimer = setTimeout(disarmQuit, 3000);
  }
  function disarmQuit() {
    clearTimeout(quitTimer);
    const btn = $('#q-quit');
    btn.classList.remove('armed');
    btn.textContent = 'やめる';
  }

  // ───────── サービス早押し ─────────
  let sp = null;

  function speedIntro() {
    show('speed');
    $('#sp-intro').hidden = false;
    $('#sp-stage').hidden = true;
    $('#sp-end').hidden = true;
    $('#sp-best').textContent = S.best.speed;
  }

  function speedStart() {
    touchDay();
    sp = { score: 0, combo: 0, xp: 0, end: Date.now() + SPEED_SECONDS * 1000, lock: false, cur: null, miss: [] };
    $('#sp-intro').hidden = true;
    $('#sp-end').hidden = true;
    $('#sp-stage').hidden = false;
    sp.timer = setInterval(speedTick, 100);
    speedNext();
    speedTick();
  }

  function speedNext() {
    let card;
    do { card = CARDS[Math.floor(Math.random() * CARDS.length)]; } while (sp.cur && card === sp.cur.card);
    // 同じカテゴリから2つ混ぜて、カテゴリだけでは当てられないようにする
    const same = shuffle(CARDS.filter((c) => c !== card && c.c === card.c));
    const other = shuffle(CARDS.filter((c) => c.c !== card.c));
    const opts = shuffle([card, ...[...same.slice(0, 2), ...other].slice(0, 3)]);
    sp.cur = { card, opts };
    $('#sp-desc').textContent = card.d;
    $('#sp-cat').textContent = card.c;
    $('#sp-penalty').innerHTML = '';
    $('#sp-opts').innerHTML = opts.map((c, k) =>
      `<button type="button" class="opt" data-action="sp-pick" data-k="${k}"><span class="key">${KEYS[k]}</span><span class="otext">${esc(c.n)}</span></button>`).join('');
    $('#sp-score').textContent = `${sp.score} 問`;
    $('#sp-combo').textContent = sp.combo >= 2 ? `${sp.combo} コンボ` : '';
  }

  function speedPick(k) {
    if (!sp || sp.lock || !sp.cur || k >= sp.cur.opts.length) return;
    const ok = sp.cur.opts[k] === sp.cur.card;
    sp.lock = true;
    const btns = document.querySelectorAll('#sp-opts .opt');
    btns.forEach((b, i) => {
      b.disabled = true;
      if (sp.cur.opts[i] === sp.cur.card) b.classList.add('is-correct');
      else if (i === k) b.classList.add('is-wrong');
    });
    S.today.n++;
    if (ok) {
      sp.score++;
      sp.combo++;
      sp.xp += 5 + Math.min(sp.combo - 1, 5);
    } else {
      sp.combo = 0;
      sp.end -= 3000;
      sp.miss.push(sp.cur.card);
      $('#sp-penalty').innerHTML = '<span class="penalty">-3秒</span>';
    }
    $('#sp-score').textContent = `${sp.score} 問`;
    setTimeout(() => {
      if (!sp) return;
      sp.lock = false;
      if (Date.now() < sp.end) speedNext();
    }, ok ? 280 : 900);
  }

  function speedTick() {
    const left = Math.max(0, sp.end - Date.now());
    const el = $('#sp-time');
    el.textContent = Math.ceil(left / 1000);
    el.classList.toggle('low', left < 10000);
    $('#sp-bar').style.width = `${(left / (SPEED_SECONDS * 1000)) * 100}%`;
    if (left <= 0) speedEnd();
  }

  function speedEnd() {
    clearInterval(sp.timer);
    const record = sp.score > S.best.speed;
    if (record) S.best.speed = sp.score;
    addXP(sp.xp);
    save();
    checkBadges();
    if (record && sp.score >= 5) confetti();
    const uniqMiss = [...new Set(sp.miss)];
    $('#sp-stage').hidden = true;
    const end = $('#sp-end');
    end.hidden = false;
    end.innerHTML = `
      <p class="eyebrow">Time up</p>
      <div class="score"><span class="score-num">${sp.score}</span><span class="score-of">問正解</span></div>
      <p class="${record ? 'verdict pass' : 'result-sub mono'}">${record ? '自己ベスト更新！' : `自己ベスト ${S.best.speed} 問`}</p>
      <p class="result-sub mono">+${sp.xp} XP</p>
      ${uniqMiss.length ? `<div class="review"><h3>まちがえたサービス</h3><div class="miss-list">${uniqMiss.map((c) => `<p><b>${esc(c.n)}</b>${esc(c.d)}</p>`).join('')}</div></div>` : ''}
      <div class="actions">
        <button type="button" class="btn primary" data-action="sp-start">もう一回</button>
        <button type="button" class="btn" data-action="home">ホームへ</button>
      </div>`;
    sp = null;
  }

  // ───────── 単語帳 ─────────
  let fc = { key: 'cards', deck: [], i: 0, reverse: false };

  function cardsStart(key = fc.key) {
    show('cards');
    const D = DECKS[key], st = D.store();
    const unknown = shuffle(D.list.filter((c) => !st[c.n]));
    const known = shuffle(D.list.filter((c) => st[c.n]));
    fc = { key, deck: [...unknown, ...known], i: 0, reverse: fc.reverse };
    $('#fc-title').textContent = D.title;
    renderCard();
  }

  function renderCard() {
    const c = fc.deck[fc.i];
    const D = DECKS[fc.key];
    const known = !!D.store()[c.n];
    const name = `<p class="face-main">${esc(c.n)}</p>`;
    const desc = `<p class="face-main desc">${esc(c.d)}</p>`;
    $('#fc-flash').classList.remove('flipped');
    $('#fc-front').innerHTML =
      `<p class="eyebrow">${esc(c.c)}</p>${fc.reverse ? desc : name}` +
      `<p class="face-hint">${known ? '<span class="known-mark">覚えた</span>・' : ''}タップでめくる</p>`;
    $('#fc-back').innerHTML = `<p class="eyebrow">${fc.reverse ? D.nameLabel : D.descLabel}</p>${fc.reverse ? name : desc}`;
    $('#fc-count').textContent = `${fc.i + 1} / ${fc.deck.length}・覚えた ${knownIn(fc.key)}`;
    $('#fc-bar').style.width = `${(knownIn(fc.key) / D.list.length) * 100}%`;
    $('#fc-reverse').textContent = fc.reverse ? '名前→説明' : '説明→名前';
  }

  function cardMark(known) {
    const c = fc.deck[fc.i];
    const st = DECKS[fc.key].store();
    touchDay();
    if (known) {
      if (!st[c.n]) { st[c.n] = 1; addXP(3); }
    } else {
      delete st[c.n];
    }
    fc.i = (fc.i + 1) % fc.deck.length;
    if (fc.i === 0) toast('1周しました。覚えていないカードから並べ直します');
    save();
    checkBadges();
    if (fc.i === 0) cardsStart(); else renderCard();
  }

  // ───────── 思い出しタイピング ─────────
  // 出題文を読んでサービス名を思い出して打つ。まずノーヒントで考え、わからなければ
  // 「頭文字ヒント」→「写して覚える」とヒントを足していく(先に自分で考えてから答えを見るほうが記憶に残る)。
  // 出題文は、カードのひとこと説明と、問題集の問題文(答えがそのサービスの択一問題)からランダムに選ぶ。
  // 言い回しが毎回変わるので、文の形ではなく中身で覚えることになる。
  // 覚え具合は箱(box)で管理する(ライトナー方式)。ノーヒントで正解すると箱が進み、次に出るまでの間隔が延びる。
  const TYPE_DAY = 864e5;
  const TYPE_INTERVAL_DAYS = { 2: 1, 3: 3, 4: 7, 5: 16, 6: 35 };
  const TYPE_MAX_BOX = 6;
  const TYPE_SESSION_CARDS = 10;
  const TYPE_NEW_PER_SESSION = 5;
  const TYPE_HINT_MISS_LIMIT = 3;
  const TYPE_MAX_APPEAR = 3;          // 同じセッションで1枚のカードが出る上限
  const TYPE_SCENARIO_RATE = 0.65;    // シナリオがあるカードで、シナリオを出す割合
  const STEPS = {
    recall: { stage: 3, label: '思い出す', hint: '読んで思い出し、Enter で答える。わからなければ「わからない」' },
    hint: { stage: 2, label: '頭文字ヒント', hint: '頭文字をたよりに打つ。3回まちがえると答えを表示' },
    copy: { stage: 1, label: '写して覚える', hint: '答えを見ながら打って覚える。このあともう一度出ます' },
  };
  // 略称や正式名でも正解にする
  const TYPE_ALIASES = {
    'Amazon S3': ['Simple Storage Service'], 'Amazon EC2': ['Elastic Compute Cloud'], 'Amazon EBS': ['Elastic Block Store'],
    'Amazon EFS': ['Elastic File System'], 'Amazon ECR': ['Elastic Container Registry'], 'Amazon ECS': ['Elastic Container Service'],
    'Amazon EKS': ['Elastic Kubernetes Service'], 'Amazon VPC': ['Virtual Private Cloud'], 'Amazon RDS': ['Relational Database Service'],
    'Amazon SQS': ['Simple Queue Service'], 'Amazon SNS': ['Simple Notification Service'], 'Amazon SES': ['Simple Email Service'],
    'Amazon EMR': ['Elastic MapReduce'], 'Amazon MSK': ['Managed Streaming for Apache Kafka'], 'Elastic Load Balancing': ['ELB'],
    'AWS IAM': ['Identity and Access Management'], 'AWS KMS': ['Key Management Service'], 'AWS WAF': ['Web Application Firewall'],
    'AWS Certificate Manager': ['ACM'], 'AWS DMS': ['Database Migration Service'], 'AWS CDK': ['Cloud Development Kit'],
    'AWS CLI': ['Command Line Interface'], 'AWS Cost and Usage Report': ['CUR', 'コストと使用状況レポート'], 'AWS Resource Access Manager': ['RAM'],
    'AWS IAM Identity Center': ['SSO', 'AWS SSO'], 'Amazon EC2 Auto Scaling': ['Auto Scaling'],
  };

  // 「Amazon」「AWS」を除いた部分を打つ(試験ではこの接頭辞はほぼ問われないため)
  function splitName(name) {
    const m = name.match(/^(Amazon|AWS)\s+(.+)$/);
    return m ? { prefix: m[1], core: m[2] } : { prefix: '', core: name };
  }
  const normType = (s) => s.toLowerCase().replace(/\(.*?\)/g, '').trim().replace(/^(amazon|aws)\s+/, '').replace(/[^a-z0-9]/g, '');
  function editDistance(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
    }
    return dp[a.length][b.length];
  }
  // 正規化した名前・略称 → カード
  const CARD_BY_KEY = new Map();
  for (const c of CARDS) for (const n of [c.n, ...(TYPE_ALIASES[c.n] || [])]) if (normType(n)) CARD_BY_KEY.set(normType(n), c);
  // 戻り値: 'exact' | 'close'(1文字違い) | null
  function judgeTyped(card, input) {
    const got = normType(input);
    if (!got) return null;
    if (CARD_BY_KEY.get(got) === card) return 'exact';
    const core = normType(card.n);
    if (core.length >= 6 && editDistance(core, got) <= 1) return 'close';
    return null;
  }
  // まちがえて打った名前が別のサービスなら、そのカードを返す(取り違えを見せるため)
  function typedOtherCard(card, input) {
    const got = normType(input);
    if (!got) return null;
    const hit = CARD_BY_KEY.get(got);
    if (hit && hit !== card) return hit;
    if (got.length < 6) return null;
    let best = null;
    for (const [k, c] of CARD_BY_KEY) if (c !== card && editDistance(k, got) <= 1) { best = c; break; }
    return best;
  }

  // カード名 → 出題に使える問題文(答えがそのサービスの択一問題で、問題文に答えの名前が入っていないもの)
  const SCENARIOS = (() => {
    const out = {};
    for (const q of QUESTIONS) {
      if (q.a.length !== 1) continue;
      const card = CARD_BY_KEY.get(normType(q.o[q.a[0]]));
      if (!card) continue;
      const names = [splitName(card.n).core, ...(TYPE_ALIASES[card.n] || [])].map((s) => s.toLowerCase());
      if (names.some((s) => q.q.toLowerCase().includes(s))) continue;
      (out[card.n] = out[card.n] || []).push(q.q);
    }
    return out;
  })();
  function pickPrompt(card, last) {
    const scen = (SCENARIOS[card.n] || []).filter((t) => t !== last);
    if (scen.length && (last === card.d || Math.random() < TYPE_SCENARIO_RATE)) {
      return { kind: 'シナリオ', text: scen[Math.floor(Math.random() * scen.length)] };
    }
    return { kind: 'ひとこと', text: card.d };
  }

  const typeState = (card) => S.typing[card.n] || { box: 0, due: 0, seen: 0, miss: 0 };
  const typeStats = () => {
    const now = Date.now();
    let due = 0, solid = 0, started = 0, mastered = 0;
    for (const c of CARDS) {
      const st = S.typing[c.n];
      if (!st) continue;
      started++;
      if (st.box >= 2 && st.due <= now) due++;
      if (st.box >= 3) solid++;
      if (st.box >= TYPE_MAX_BOX) mastered++;
    }
    return { due, solid, started, mastered, fresh: CARDS.length - started };
  };

  let tp = null;

  function typingStart() {
    show('typing');
    const now = Date.now();
    const seen = CARDS.filter((c) => S.typing[c.n]);
    // 復習期限が来たカード(古い順) → 学習途中のカード → 新しいカード の順に詰める
    const due = seen.filter((c) => S.typing[c.n].box >= 2 && S.typing[c.n].due <= now)
      .sort((a, b) => S.typing[a.n].due - S.typing[b.n].due);
    const learning = shuffle(seen.filter((c) => S.typing[c.n].box < 2));
    const fresh = shuffle(CARDS.filter((c) => !S.typing[c.n]));
    let picks = [...due, ...learning].slice(0, TYPE_SESSION_CARDS);
    const room = Math.min(TYPE_NEW_PER_SESSION, TYPE_SESSION_CARDS - picks.length);
    if (room > 0) picks = picks.concat(fresh.slice(0, room));
    if (!picks.length) picks = shuffle(seen).slice(0, TYPE_SESSION_CARDS); // 全部覚えて期限前なら自由練習
    tp = {
      queue: shuffle(picks).map((c) => ({ card: c, appear: 1, last: null })),
      attempts: 0, ok: 0, combo: 0, maxCombo: 0, xp: 0,
      ups: [], misses: [], cur: null,
    };
    $('#tp-end').hidden = true;
    $('#tp-stage').hidden = false;
    typingNext();
  }

  function typingNext() {
    if (!tp.queue.length) { typingEnd(); return; }
    const item = tp.queue.shift();
    tp.cur = { ...item, prompt: pickPrompt(item.card, item.last), step: 'recall', input: '', miss: 0, settled: false };
    $('#tp-desc').textContent = tp.cur.prompt.text;
    $('#tp-kind').textContent = tp.cur.prompt.kind;
    $('#tp-feedback').hidden = true;
    $('#tp-next').hidden = true;
    typingRenderStep();
    typingRenderBar();
  }

  function typingRenderStep() {
    const cur = tp.cur;
    const step = STEPS[cur.step];
    const label = $('#tp-stage-label');
    label.textContent = step.label;
    label.dataset.stage = step.stage;
    $('#tp-prefix').textContent = cur.step === 'recall' ? '' : splitName(cur.card.n).prefix;
    $('#tp-hint').textContent = step.hint;
    $('#tp-giveup').hidden = cur.step === 'copy';
    const input = $('#tp-input');
    input.value = '';
    input.disabled = false;
    input.placeholder = cur.step === 'recall' ? 'サービス名を入力して Enter' : 'ここに入力';
    typingRenderTarget();
    input.focus({ preventScroll: true });
  }

  function typingRenderBar() {
    const left = tp.queue.length + (tp.cur && !tp.cur.settled ? 1 : 0);
    $('#tp-count').textContent = `のこり ${left}`;
    const all = tp.attempts + left;
    $('#tp-bar').style.width = `${all ? (tp.attempts / all) * 100 : 0}%`;
    const combo = $('#tp-combo');
    combo.hidden = tp.combo < 2;
    combo.textContent = `${tp.combo} コンボ`;
  }

  // 打つ文字列(接頭辞を除いた名前)を、入力に合わせて色分けして表示する
  function typingRenderTarget() {
    const { core } = splitName(tp.cur.card.n);
    const { input, step, settled } = tp.cur;
    const box = $('#tp-target');
    if (step === 'recall' && !settled) {
      box.innerHTML = '<span class="tp-q">？</span>';
      return;
    }
    // 単語の途中で折り返さないよう、単語ごとにまとめる(空白の位置でだけ改行できる)
    let html = '';
    let word = '';
    const flush = () => { if (word) html += `<span class="tw">${word}</span>`; word = ''; };
    for (let i = 0; i < core.length; i++) {
      const ch = core[i];
      const typed = input[i];
      const isHead = i === 0 || core[i - 1] === ' ' || core[i - 1] === '-';
      let span;
      if (settled) {
        span = `<span class="tc ok">${esc(ch)}</span>`;
      } else if (typed !== undefined) {
        const good = typed.toLowerCase() === ch.toLowerCase();
        span = `<span class="tc ${good ? 'ok' : 'ng'}">${esc(good ? ch : (typed === ' ' ? '␣' : typed))}</span>`;
      } else if (step === 'copy' || ch === ' ' || isHead) {
        span = `<span class="tc ${i === input.length ? 'cur' : 'todo'}${step === 'hint' ? ' head' : ''}">${ch === ' ' ? '&nbsp;' : esc(ch)}</span>`;
      } else {
        span = `<span class="tc ${i === input.length ? 'cur' : 'todo'} blank">_</span>`;
      }
      if (ch === ' ') { flush(); html += span + '<wbr>'; } else { word += span; }
    }
    flush();
    if (!settled && input.length > core.length) html += `<span class="tc ng">${esc(input.slice(core.length))}</span>`;
    box.innerHTML = html;
  }

  function showNote(cls, html) {
    const fb = $('#tp-feedback');
    fb.className = 'tp-feedback ' + cls;
    fb.innerHTML = html;
    fb.hidden = false;
  }
  // 取り違えたサービスと、今回の答えの違いを見せる
  function contrastHtml(other, card) {
    return `<p class="tp-vs"><span>入力した <b>${esc(other.n)}</b></span><span>${esc(other.d)}</span></p>` +
      (card ? `<p class="tp-vs"><span>今回の答え <b>${esc(card.n)}</b></span><span>${esc(card.d)}</span></p>` : '');
  }

  // ヒントを1段階増やす(思い出す → 頭文字ヒント → 写して覚える)
  function typingStepDown(wrongInput) {
    const cur = tp.cur;
    const other = wrongInput ? typedOtherCard(cur.card, wrongInput) : null;
    cur.step = cur.step === 'recall' ? 'hint' : 'copy';
    cur.input = '';
    cur.miss = 0;
    if (other) {
      showNote('ng', `<b>${esc(other.n)} ではありません</b>${contrastHtml(other)}`);
    } else if (wrongInput) {
      showNote('ng', `<b>ちがいます</b><span>${cur.step === 'hint' ? '頭文字をヒントに、もう一度' : '答えを見ながら打ってみましょう'}</span>`);
    } else {
      $('#tp-feedback').hidden = true;
    }
    typingRenderStep();
  }

  function typingInput(value) {
    const cur = tp && tp.cur;
    if (!cur || cur.settled) return;
    const prev = cur.input;
    cur.input = value;
    if (cur.step === 'recall') return;
    const { core } = splitName(cur.card.n);
    // 新しく打った文字がまちがっていたらミスを数える
    if (value.length > prev.length) {
      const i = value.length - 1;
      if (value.slice(0, i) === prev.slice(0, i) && (i >= core.length || value[i].toLowerCase() !== core[i].toLowerCase())) {
        cur.miss++;
        const t = $('#tp-target');
        t.classList.remove('shake'); void t.offsetWidth; t.classList.add('shake');
      }
    }
    typingRenderTarget();
    if (normType(value) === normType(core)) {
      typingSettle(cur.step);
    } else if (cur.step === 'hint' && cur.miss >= TYPE_HINT_MISS_LIMIT) {
      typingStepDown(null);
      showNote('ng', '<b>3回まちがえたので答えを表示</b><span>見ながら打って覚えましょう</span>');
    }
  }

  function typingEnter() {
    const cur = tp && tp.cur;
    if (!cur) return;
    if (cur.settled) { if (!$('#tp-next').hidden) typingNext(); return; }
    if (cur.step !== 'recall' || !cur.input.trim()) return; // ヒントと写すは打ち終わると自動で判定する
    const result = judgeTyped(cur.card, cur.input);
    if (result) typingSettle('recall', result);
    else typingStepDown(cur.input);
  }

  function typingGiveUp() {
    const cur = tp && tp.cur;
    if (!cur || cur.settled || cur.step === 'copy') return;
    typingStepDown(null);
  }

  // result: 'recall'(ノーヒントで正解) | 'hint'(頭文字ヒントで正解) | 'copy'(写した)
  function typingSettle(result, how) {
    const cur = tp.cur;
    cur.settled = true;
    const card = cur.card;
    const st = { ...typeState(card) };
    st.seen++;
    touchDay();
    S.today.n++;
    tp.attempts++;

    let gain;
    if (result === 'recall') {
      tp.ok++;
      tp.combo++;
      tp.maxCombo = Math.max(tp.maxCombo, tp.combo);
      gain = 6 + Math.min(tp.combo - 1, 5);
      st.box = Math.min(Math.max(st.box, 1) + 1, TYPE_MAX_BOX);
      st.due = Date.now() + (TYPE_INTERVAL_DAYS[st.box] || 35) * TYPE_DAY;
      tp.ups.push({ card, box: st.box });
    } else {
      tp.combo = 0;
      gain = result === 'hint' ? 2 : 1;
      st.box = result === 'hint' ? 1 : 0;
      st.due = 0;
      st.miss++;
      if (!tp.misses.includes(card)) tp.misses.push(card);
      // 同じセッションの少し後に、別の出題文でもう一度「思い出す」から出す
      if (cur.appear < TYPE_MAX_APPEAR) {
        tp.queue.splice(Math.min(3, tp.queue.length), 0, { card, appear: cur.appear + 1, last: cur.prompt.text });
      }
    }
    S.typing[card.n] = st;
    tp.xp += gain;
    addXP(gain);
    save();
    checkBadges();

    $('#tp-prefix').textContent = splitName(card.n).prefix;
    typingRenderTarget();
    $('#tp-giveup').hidden = true;
    // シナリオで出したときは、ひとこと説明も見せて「どの言葉が決め手か」をつなげる
    const memo = cur.prompt.kind === 'シナリオ' ? `<span class="tp-memo">ひとこと：${esc(card.d)}</span>` : '';
    if (result === 'recall') {
      showNote('ok', `<b>${how === 'close' ? 'おしい、ほぼ正解！ つづりを確認' : '正解'}</b><span class="mono">+${gain} XP・次は ${TYPE_INTERVAL_DAYS[st.box] || 35}日後</span>${memo}`);
      $('#tp-target').classList.add('pop');
      setTimeout(() => $('#tp-target').classList.remove('pop'), 400);
      if (how === 'close' || memo) {
        $('#tp-next').hidden = false;
      } else {
        setTimeout(() => { if (tp && tp.cur === cur) typingNext(); }, 800);
      }
    } else {
      const again = cur.appear < TYPE_MAX_APPEAR ? 'このあと別の出題文でもう一度出ます' : '次のセッションでまた出ます';
      showNote('ng', `<b>${result === 'hint' ? 'ヒントで正解' : '写して覚えた'}</b><span class="mono">+${gain} XP・${again}</span>${memo}`);
      $('#tp-next').hidden = false;
    }
    typingRenderBar();
    $('#tp-input').focus({ preventScroll: true });
  }

  function typingEnd() {
    save();
    checkBadges();
    if (tp.ok === tp.attempts && tp.ok >= 5) confetti();
    const stats = typeStats();
    const ups = tp.ups;
    $('#tp-stage').hidden = true;
    const end = $('#tp-end');
    end.hidden = false;
    end.innerHTML = `
      <p class="eyebrow">Recall typing</p>
      <div class="score"><span class="score-num">${tp.ok}</span><span class="score-of">/ ${tp.attempts} 回ノーヒントで正解</span></div>
      <p class="result-sub mono">+${tp.xp} XP・最大 ${tp.maxCombo} コンボ</p>
      <div class="breakdown">
        <div class="bd-row"><span class="dcode" style="--dc: var(--d3)">思出</span><span>ノーヒントで打てた</span><span class="mono">${CARDS.filter((c) => typeState(c).box >= 2).length}/${CARDS.length}</span></div>
        <div class="bd-row"><span class="dcode" style="--dc: var(--d1)">定着</span><span>3日以上あけても思い出せた</span><span class="mono">${stats.solid}/${CARDS.length}</span></div>
      </div>
      ${ups.length ? `<div class="review"><h3>思い出せたカード</h3><div class="miss-list">${ups.map((u) => `<p><b>${esc(u.card.n)}</b>次は${TYPE_INTERVAL_DAYS[u.box] || 35}日後</p>`).join('')}</div></div>` : ''}
      ${tp.misses.length ? `<div class="review"><h3>ヒントが必要だったカード</h3><div class="miss-list">${tp.misses.map((c) => `<p><b>${esc(c.n)}</b>${esc(c.d)}</p>`).join('')}</div></div>` : ''}
      <div class="actions">
        <button type="button" class="btn primary" data-action="typing">つづける</button>
        <button type="button" class="btn" data-action="home">ホームへ</button>
      </div>`;
    tp.cur = null;
  }

  $('#tp-input').addEventListener('input', (e) => typingInput(e.target.value));
  $('#tp-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); typingEnter(); }
  });

  // ───────── 演出 ─────────
  function toast(msg, kind = '') {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.classList.add('out'), 2600);
    setTimeout(() => t.remove(), 3100);
  }

  function confetti() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cv = $('#fx');
    const ctx = cv.getContext('2d');
    const w = window.innerWidth, h = window.innerHeight, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cs = getComputedStyle(document.documentElement);
    const colors = ['--xp', '--d1', '--d2', '--d3', '--d4'].map((v) => cs.getPropertyValue(v).trim());
    const ps = Array.from({ length: 90 }, () => ({
      x: w / 2, y: h * 0.35,
      vx: (Math.random() - 0.5) * 11, vy: -Math.random() * 10 - 3,
      r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
      w: 6 + Math.random() * 5, h: 3 + Math.random() * 4,
      c: colors[Math.floor(Math.random() * colors.length)],
    }));
    const t0 = performance.now();
    cv.hidden = false;
    const frame = (t) => {
      const el = t - t0;
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = Math.max(0, 1 - el / 1700);
      for (const p of ps) {
        p.vy += 0.25; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.c;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (el < 1700) requestAnimationFrame(frame);
      else { ctx.clearRect(0, 0, w, h); cv.hidden = true; }
    };
    requestAnimationFrame(frame);
  }

  function stopTimers() {
    if (tp && $('#typing').hidden === false) tp = null;
    if (run && run.timer) { clearInterval(run.timer); run.timer = null; }
    if (sp && sp.timer) { clearInterval(sp.timer); sp = null; }
  }

  // ───────── 入力 ─────────
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    switch (el.dataset.action) {
      case 'home': show('home'); break;
      case 'quest': begin({ mode: 'quest', d: Number(el.dataset.d) || 0 }); break;
      case 'plan-quest': {
        const ph = planNow().cur;
        if (ph && ph.ds) begin({ mode: 'quest', ds: ph.ds, label: ph.name });
        break;
      }
      case 'mock': begin({ mode: 'mock', size: 'mini' }); break;
      case 'full': begin({ mode: 'mock', size: 'full' }); break;
      case 'review': begin({ mode: 'review' }); break;
      case 'again': begin(run.spec); break;
      case 'pick': pick(Number(el.dataset.k)); break;
      case 'submit': submit(); break;
      case 'quit': quitQuiz(); break;
      case 'speed': speedIntro(); break;
      case 'typing': typingStart(); break;
      case 'tp-next': typingNext(); break;
      case 'tp-giveup': typingGiveUp(); break;
      case 'sp-start': speedStart(); break;
      case 'sp-pick': speedPick(Number(el.dataset.k)); break;
      case 'cards': cardsStart(el.dataset.deck); break;
      case 'flip': $('#fc-flash').classList.toggle('flipped'); break;
      case 'fc-known': cardMark(true); break;
      case 'fc-unknown': cardMark(false); break;
      case 'fc-reverse': fc.reverse = !fc.reverse; renderCard(); break;
      case 'reset':
        $('#reset-area').innerHTML = '<span class="confirm">すべての記録を消しますか？' +
          '<button type="button" class="btn sm" data-action="reset-yes">消す</button>' +
          '<button type="button" class="btn sm" data-action="reset-no">やめる</button></span>';
        break;
      case 'reset-yes': S = blank(); save(); toast('学習記録をリセットしました'); show('home'); break;
      case 'reset-no': renderHome(); break;
      case 'sync-save': syncConnect($('#sync-code').value); break;
      case 'sync-now': syncFlush().then(renderSyncStatus); break;
      case 'sync-clear': syncDisconnect(); break;
    }
  });

  // 試験日の変更
  document.addEventListener('change', (e) => {
    if (e.target.id !== 'exam-date') return;
    const v = e.target.value;
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { S.plan.exam = v; S.plan.day = null; save(); toast('試験日に合わせてプランを組み直しました'); }
    renderHome();
  });

  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const onButton = e.target.tagName === 'BUTTON';
    const key = e.key.toLowerCase();
    let idx = '1234'.indexOf(key);
    if (idx < 0) idx = 'abcd'.indexOf(key);

    if (!$('#quiz').hidden && run) {
      if (idx >= 0) { pick(idx); e.preventDefault(); }
      else if (e.key === 'Enter' && !onButton) { submit(); e.preventDefault(); }
    } else if (!$('#speed').hidden && sp && !$('#sp-stage').hidden) {
      if (idx >= 0) { speedPick(idx); e.preventDefault(); }
    } else if (!$('#cards').hidden) {
      if (e.key === ' ' && !onButton) { $('#fc-flash').classList.toggle('flipped'); e.preventDefault(); }
      else if (e.key === 'ArrowRight') cardMark(true);
      else if (e.key === 'ArrowLeft') cardMark(false);
    }
  });

  // ───────── 記録の連携 (Obsidian の学習ログへ1日1行) ─────────
  // 送るのはその日のまとめだけ。連携コード(https://…/#トークン)はこの端末の localStorage にだけ置き、コードには書かない。
  // 送信は日付ごとの上書き(PUT)なので、何回送っても1日1行。送れなかった分は outbox に残して、次に開いたときや電波が戻ったときに送る。
  // サーバーが落ちていても、ここで起きたエラーはアプリの動作に影響させない。
  const SYNC_KEY = 'clf-c02-quest-sync-v1';
  const SYNC_KEEP_DAYS = 60;
  const SYNC_DELAY = 15000;
  const SYNC_TIMEOUT = 8000;
  let syncTimer = null;
  let syncBusy = false;

  function syncLoad() {
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (raw) return Object.assign({ url: '', token: '', outbox: {}, sent: {}, last: null }, JSON.parse(raw));
    } catch (e) { /* 読めなければ未設定扱い */ }
    return { url: '', token: '', outbox: {}, sent: {}, last: null };
  }
  function syncSave(cfg) {
    const keep = (o) => Object.fromEntries(Object.keys(o).sort().slice(-SYNC_KEEP_DAYS).map((k) => [k, o[k]]));
    cfg.outbox = keep(cfg.outbox);
    cfg.sent = keep(cfg.sent);
    try { localStorage.setItem(SYNC_KEY, JSON.stringify(cfg)); } catch (e) { /* 保存できなくても学習は続けられる */ }
  }
  const syncOn = (cfg = syncLoad()) => !!(cfg.url && cfg.token);

  function daySummary() {
    const t = S.today;
    const d = {};
    const weak = [];
    for (const dm of DOMAINS) {
      const v = t.d && t.d[dm.id];
      if (!v || !v[0]) continue;
      d[dm.id] = [v[0], v[1]];
      if (v[0] >= 3 && v[1] / v[0] < 0.7) weak.push(dm.id);
    }
    weak.sort((a, b) => d[a][1] / d[a][0] - d[b][1] / d[b][0]);
    return { v: 1, date: t.date, n: t.n, qn: t.qn, c: t.c, d, weak, streak: streakNow(), ready: pct(readiness()) };
  }

  function syncStage() {
    try {
      const cfg = syncLoad();
      if (!syncOn(cfg)) return;
      if (S.today.date !== ymd() || S.streak.last !== S.today.date) return;
      const sum = daySummary();
      const j = JSON.stringify(sum);
      if (cfg.sent[sum.date] === j || JSON.stringify(cfg.outbox[sum.date]) === j) return;
      cfg.outbox[sum.date] = sum;
      syncSave(cfg);
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => syncFlush(), SYNC_DELAY);
    } catch (e) { /* 連携の失敗で学習を止めない */ }
  }

  async function syncFetch(cfg, path, init = {}) {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), SYNC_TIMEOUT);
    try {
      return await fetch(cfg.url + path, {
        ...init,
        cache: 'no-store',
        signal: ctrl.signal,
        headers: { Authorization: `Bearer ${cfg.token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      });
    } finally {
      clearTimeout(tm);
    }
  }

  async function syncFlush(keepalive = false) {
    clearTimeout(syncTimer);
    if (syncBusy || !syncOn()) return;
    if (navigator.onLine === false) return;
    syncBusy = true;
    try {
      for (const date of Object.keys(syncLoad().outbox).sort()) {
        const cfg = syncLoad();
        const body = JSON.stringify(cfg.outbox[date]);
        if (!body) continue;
        let res;
        try {
          res = await syncFetch(cfg, `/v1/days/${date}`, { method: 'PUT', body, keepalive });
        } catch (e) {
          cfg.last = { at: Date.now(), ok: false, why: navigator.onLine === false ? 'offline' : 'network' };
          syncSave(cfg);
          break;
        }
        const now = syncLoad();
        if (res.ok || res.status === 400) {
          if (JSON.stringify(now.outbox[date]) === body) delete now.outbox[date];
          if (res.ok) now.sent[date] = body;
          now.last = { at: Date.now(), ok: res.ok, why: res.ok ? '' : 'rejected' };
          syncSave(now);
        } else {
          now.last = { at: Date.now(), ok: false, why: res.status === 401 ? 'auth' : 'server' };
          syncSave(now);
          break;
        }
      }
    } catch (e) {
      /* 想定外のエラーも握りつぶして、次の機会に送り直す */
    } finally {
      syncBusy = false;
    }
  }

  function syncStart() {
    if (!syncOn()) return;
    syncStage();
    syncFlush();
    window.addEventListener('online', () => syncFlush());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') syncFlush(true); });
  }

  async function syncConnect(code) {
    let url, token;
    try {
      const u = new URL(String(code || '').trim());
      token = decodeURIComponent(u.hash.slice(1));
      if (u.protocol !== 'https:' || token.length < 32) throw new Error('format');
      url = u.origin + u.pathname.replace(/\/+$/, '');
    } catch (e) {
      toast('連携コードの形がちがうみたいです(https://…/#… の形)');
      return;
    }
    const cfg = Object.assign(syncLoad(), { url, token, last: null });
    try {
      const res = await syncFetch(cfg, '/v1/ping');
      if (res.status === 401) { toast('連携コードが合っていません'); return; }
      if (!res.ok) throw new Error(String(res.status));
    } catch (e) {
      toast('連携先につながりませんでした。電波を確認してもう一度試してください');
      return;
    }
    const first = !syncOn();
    syncSave(cfg);
    if (first) syncStart();
    else { syncStage(); await syncFlush(); }
    toast('Obsidian の学習ログと連携しました');
    renderHome();
  }

  function syncDisconnect() {
    try { localStorage.removeItem(SYNC_KEY); } catch (e) { /* 同上 */ }
    toast('連携を解除しました');
    renderHome();
  }

  function syncStatusText() {
    const cfg = syncLoad();
    if (!syncOn(cfg)) return '未設定';
    const waiting = Object.keys(cfg.outbox).length;
    const L = cfg.last;
    const when = L ? new Date(L.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const why = { offline: 'オフライン', network: 'つながらない', auth: '連携コードが無効', server: 'サーバー側のエラー', rejected: '送ったデータが受け付けられなかった' };
    let txt = L && L.ok ? `連携中・最後に送ったのは ${when}` : L ? `連携中・${when} に送れず(${why[L.why] || L.why})` : '連携中・まだ送っていません';
    if (waiting) txt += `・未送信 ${waiting}日分(次に開いたときに送ります)`;
    return txt;
  }
  function renderSyncStatus() {
    const el = $('#sync-status');
    if (el) el.textContent = syncStatusText();
  }

  function syncHtml() {
    const on = syncOn();
    return `
      <details class="panel sync">
        <summary>記録の連携(Obsidian)</summary>
        <p class="note">その日に解いた数・正答率・苦手ドメイン・連続日数だけを、1日1行の学習ログとして送ります。問題ごとの記録は送りません。</p>
        <p class="note mono" id="sync-status">${esc(syncStatusText())}</p>
        ${on ? `
        <div class="sync-row">
          <button type="button" class="btn sm" data-action="sync-now">今すぐ送る</button>
          <button type="button" class="link" data-action="sync-clear">連携を解除</button>
        </div>` : `
        <div class="sync-row">
          <input id="sync-code" class="sync-input" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="連携コードを貼り付け" aria-label="連携コード">
          <button type="button" class="btn sm" data-action="sync-save">連携する</button>
        </div>`}
      </details>`;
  }

  // PWA: オフラインで動くように Service Worker を登録する(HTTPS か localhost で単体表示のときだけ)
  function registerServiceWorker() {
    try {
      if (inFrame || !('serviceWorker' in navigator)) return;
      if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
      navigator.serviceWorker.register('sw.js').catch(() => { /* 登録できなくても通常どおり動く */ });
      // 記録がブラウザの容量整理で消されにくくなるよう依頼する(対応ブラウザのみ)
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch (e) { /* 同上 */ }
  }

  // 起動
  document.documentElement.lang = 'ja';
  if (S.today.date !== ymd()) S.today = freshToday(ymd());
  show('home');
  registerServiceWorker();
  syncStart();
})();
