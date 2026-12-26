import { Chessground } from './dist/chessground.js';
import { Chess } from './dist/chess.js';
import { track, trackView, bucket } from './stats.js';
import { challengeHash, parseChallenge, rolesOf, worthChallenging } from './challenge.js';
import {
  LEVEL, LEVELS, TRIES, currentStreak, fallAt, judge, numberFromHash, pickTrap, record, shareText, tiles, trapNumber, untilMidnight,
} from './trap.js';

// ---------------------------------------------------------------- helpers

const $ = (sel, root = document) => root.querySelector(sel);
const S = {}; // state of the review view

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

// "browser" mode (the public site): there is no server. Games come straight from
// Chess.com or Lichess, and Stockfish and Maia run in this page's own workers
// (static/dist, built by `npm run build`). "server" mode talks to the Python API.
const BROWSER = document.querySelector('meta[name="smartchess-mode"]')?.content === 'browser';
// The explanation proxy (infra/app, llm_lambda.py): without it the browser version has only template explanations.
const LLM_URL = document.querySelector('meta[name="smartchess-llm"]')?.content || '';
// Anonymous counters (stats_lambda.py); described in the privacy note of the About page.
const STATS_URL = document.querySelector('meta[name="smartchess-stats"]')?.content || '';
// The fingerprint of this page's code (export.py), shown in the footer.
const BUILD = document.querySelector('meta[name="smartchess-build"]')?.content || '';

// A phone keeps a tab alive for days, and moving between the hash routes never reloads
// the page. When the tab comes back, ask the live site for its build: if it changed,
// reload at once on the home, or at the next page change in the middle of a review.
let outdated = false;
let checkedAt = 0;
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !BUILD || outdated || Date.now() - checkedAt < 60_000) return;
  checkedAt = Date.now();
  try {
    const live = await (await fetch('./', { cache: 'no-store' })).text();
    outdated = !live.includes(`name="smartchess-build" content="${BUILD}"`);
  } catch { return; /* offline: keep this version */ }
  if (outdated && !/^#\/(game|demo)\//.test(location.hash)) location.reload();
});
if (BUILD) $('.site-footer')?.append(` · version ${BUILD}`);
$('.site-footer a[href="coffee.html"]')?.addEventListener('click', () => track('coffee'));
trackView(); // anonymous counters, see stats.js and the privacy note on the About page

let backend = null;
async function browserBackend() {
  if (!backend) {
    const { createBackend } = await import('./dist/backend.js');
    backend = createBackend({ base: new URL('./dist/', import.meta.url), llmUrl: LLM_URL });
  }
  return backend;
}

// The link to share for a demo position. The public site has a page for each one, with its own picture
// in the preview (web/pages.py): what follows a # never reaches the apps that draw previews.
const demoUrl = id => new URL(BROWSER ? `position-${id}.html` : `#/demo/${id}`, location.href).href;
let demosCache = null;
async function loadDemos() {
  if (!demosCache) {
    try {
      const r = await fetch(new URL('./demos.json', import.meta.url));
      demosCache = r.ok ? await r.json() : [];
    } catch {
      demosCache = [];
    }
  }
  return demosCache;
}

let trapsCache = null;
async function loadTraps() {
  if (!trapsCache?.length) {
    try {
      const r = await fetch(new URL('./traps.json', import.meta.url));
      trapsCache = r.ok ? await r.json() : [];
    } catch {
      trapsCache = [];
    }
  }
  return trapsCache;
}

async function api(path, opts) {
  if (BROWSER) return (await browserBackend()).api(path, opts);
  const r = await fetch(path, opts);
  // The session ended (password changed or cookie gone): back to the sign-in page.
  if (r.status === 401) location.href = '/login';
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw Object.assign(new Error(body.detail || r.statusText), { status: r.status });
  }
  return r.json();
}

const post = (path, body) => api(path, {
  method: 'POST',
  headers: body ? { 'Content-Type': 'application/json' } : undefined,
  body: body ? JSON.stringify(body) : undefined,
});

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('sc.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sc.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const pct = p => (p > 0 && p < 0.005 ? '<1%' : `${Math.round(p * 100)}%`);
const turnOf = fen => (fen.split(' ')[1] === 'w' ? 'white' : 'black');
const moveLabel = p => `${p.move_number}${p.color === 'white' ? '.' : '...'}${p.san}`;

async function copyText(btn, text, done = 'Copied!') {
  try {
    await navigator.clipboard.writeText(text);
    const prev = btn.textContent;
    btn.textContent = done;
    setTimeout(() => { if (btn.textContent === done) btn.textContent = prev; }, 1600);
  } catch { /* clipboard blocked */ }
}

// Keyboard left/right navigation for any role="tablist" container.
function enableTabKeys(container) {
  container.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const items = [...container.querySelectorAll('[role="tab"]')];
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const next = items[(i + (e.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length];
    next.focus();
    next.click();
  });
}

// SAN tokens inside free text, highlighted as moves (text nodes only: LLM output is never HTML).
const SAN_RE = /(\d+\.(?:\.\.)?\s?)?(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?|[a-h][1-8](?:=[QRBN])?)[+#]?[!?]*/g;
function richText(text) {
  const out = [];
  let last = 0;
  for (const m of (text || '').matchAll(SAN_RE)) {
    const before = text[m.index - 1];
    if (before && /[\w'’]/.test(before)) continue; // part of a word
    out.push(text.slice(last, m.index), el('span', { class: 'mv' }, m[0]));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

// Move classifications. At key moments a move that is one of the three options
// is judged "simple" or "tricky" by the backend, never as an inaccuracy.
const JUDGEMENTS = {
  best: { label: 'Best', phrase: 'is the best move' },
  simple: { label: 'Simplest', phrase: 'is the simplest move' },
  tricky: { label: 'Trickiest', phrase: 'is the trickiest move' },
  excellent: { label: 'Excellent', phrase: 'is excellent' },
  good: { label: 'Good', phrase: 'is good' },
  inaccuracy: { label: 'Inaccuracy', phrase: 'is an inaccuracy' },
  mistake: { label: 'Mistake', phrase: 'is a mistake' },
  blunder: { label: 'Blunder', phrase: 'is a blunder' },
};

// Chess.com-style badges: a colored disc with a white glyph (star, shield for the
// simplest move, bolt for the trickiest, check, or punctuation).
const GLYPHS = {
  best: '<path d="M10 3.8l1.53 4.1 4.37.18-3.43 2.72 1.17 4.22L10 12.6l-3.64 2.42 1.17-4.22-3.43-2.72 4.37-.18z"/>',
  simple: '<path d="M10 3.7l5.3 2v4c0 3.3-2.2 5.6-5.3 6.6-3.1-1-5.3-3.3-5.3-6.6v-4z"/>',
  tricky: '<path d="M11.4 3.4L5.6 11.1h3.7l-1 5.5 6.1-7.9h-3.9z"/>',
  good: '<path class="stroke" d="M5.7 10.3l2.9 2.9 5.7-6.2"/>',
};
const MARKS = { excellent: '!', inaccuracy: '?!', mistake: '?', blunder: '??' };

function jIcon(key, cls = '') {
  const e = el('span', { class: `j-icon j-${key} ${cls}`, title: JUDGEMENTS[key]?.label });
  const mark = MARKS[key];
  const glyph = GLYPHS[key]
    || `<text x="10" y="${mark.length > 1 ? 13.6 : 14.4}" font-size="${mark.length > 1 ? 9.5 : 12.5}">${mark}</text>`;
  e.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10"/>${glyph}</svg>`;
  return e;
}

const ROLES = {
  best: { label: 'Best', brush: 'best' },
  simple: { label: 'Simplest', brush: 'simple' },
  tricky: { label: 'Trickiest', brush: 'tricky' },
};

// Facts written before the switch to English say "bianco"/"nero".
const SIDES = { white: 'White', black: 'Black', bianco: 'White', nero: 'Black' };

const KINDS = {
  mistake: { icon: '✦', label: 'Mistake to review', short: 'mistake' },
  choice: { icon: '◆', label: 'Practical choice', short: 'choice' },
};

function tcLabel(tc) {
  if (!tc) return '';
  if (tc.includes('/')) return `${Math.round(+tc.split('/')[1] / 86400)} d/move`;
  const [base, inc] = tc.split('+').map(Number);
  const min = base >= 60 ? `${Math.round(base / 60)}` : `${base}s`;
  return inc ? `${min}|${inc}` : `${min} min`;
}

function whenLabel(ts) {
  if (!ts) return '';
  const days = Math.floor((Date.now() / 1000 - ts) / 86400);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function spinner() {
  return el('span', { class: 'dots', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'));
}

// A soft wooden "tock" for moves, synthesised so no audio files are needed.
let audio;
function tock(san) {
  if (!store.get('sound', true)) return;
  try {
    audio ||= new AudioContext();
    const t = audio.currentTime;
    const capture = san?.includes('x');
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(capture ? 520 : 360, t);
    osc.frequency.exponentialRampToValueAtTime(capture ? 170 : 130, t + 0.09);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(capture ? 0.28 : 0.2, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.14);
  } catch { /* audio unavailable */ }
}

// ---------------------------------------------------------------- theme

function applyTheme(t) {
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}
applyTheme(store.get('theme', null));
$('#theme-toggle').addEventListener('click', () => {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const current = document.documentElement.dataset.theme || (dark ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  store.set('theme', next);
  applyTheme(next);
});

const fadedBrush = (key, color) => ({ key, color, opacity: 0.32, lineWidth: 8 });
const BOARD_BRUSHES = {
  best: { key: 'best', color: '#4f8a4a', opacity: 0.9, lineWidth: 12 },
  simple: { key: 'simple', color: '#3f7cac', opacity: 0.9, lineWidth: 12 },
  tricky: { key: 'tricky', color: '#d98a2b', opacity: 0.9, lineWidth: 12 },
  bestFaded: fadedBrush('bestFaded', '#4f8a4a'),
  simpleFaded: fadedBrush('simpleFaded', '#3f7cac'),
  trickyFaded: fadedBrush('trickyFaded', '#d98a2b'),
  played: { key: 'played', color: '#b9473f', opacity: 0.5, lineWidth: 8 },
  hint: { key: 'hint', color: '#4f8a4a', opacity: 0.6, lineWidth: 9 },
};

function boardShapes(groups, sel, playedUci = null, hint = null) {
  const out = [];
  const used = new Set();
  const selected = sel === -1 ? playedUci : groups[sel]?.c.uci;
  const lit = groups.findIndex(g => g.c.uci === selected);
  groups.forEach((g, i) => {
    const role = g.roles[0];
    out.push({ orig: g.c.uci.slice(0, 2), dest: g.c.uci.slice(2, 4), brush: i === lit ? ROLES[role].brush : `${ROLES[role].brush}Faded` });
    g.roles.forEach(r => used.add(r));
  });
  if (playedUci && !groups.some(g => g.c.uci === playedUci)) {
    out.push({ orig: playedUci.slice(0, 2), dest: playedUci.slice(2, 4), brush: 'played' });
    used.add('played');
  }
  if (hint) {
    out.push({ orig: hint.slice(0, 2), dest: hint.slice(2, 4), brush: 'hint' });
    used.add('best');
  }
  return { shapes: out, used };
}

function legendItems(used) {
  const labels = { best: 'Best', simple: 'Simplest', tricky: 'Trickiest', played: 'Your move' };
  return [...used].map(r => el('span', {}, el('i', { class: `sw ${r}` }), labels[r]));
}

// ---------------------------------------------------------------- router

let cleanup = () => {};
window.addEventListener('hashchange', route);
route();

function route() {
  if (outdated) { location.reload(); return; }
  cleanup();
  cleanup = () => {};
  const inBoard = /^#\/(game|demo)(\/|$)/.test(location.hash);
  // The review fills the window: the footer would only get in the way.
  document.body.classList.toggle('in-review', inBoard);
  document.body.classList.remove('compact-review');
  $('#app').classList.remove('home');
  const topDemo = $('.top-demo');
  if (topDemo) topDemo.classList.toggle('on', /^#\/demo(\/|$)/.test(location.hash));
  const topAbout = $('.top-about');
  if (topAbout) topAbout.classList.toggle('on', location.hash === '#/about');
  // trap.html is this same page with its own title and picture for shared links (web/pages.py).
  const inTrap = /^#\/trap(\/|$)/.test(location.hash) || (!location.hash && /\/trap\.html$/.test(location.pathname));
  $('.top-trap')?.classList.toggle('on', inTrap);
  const m = location.hash.match(/^#\/game\/(\w+)(?:\/(\d+))?/);
  const dm = location.hash.match(/^#\/demo(?:\/([\w-]+))?/);
  if (m) renderReview(m[1], m[2] ? Number(m[2]) : 0);
  else if (dm) renderDemo(dm[1] || '');
  else if (location.hash === '#/about') renderAbout();
  else if (location.hash.startsWith('#/c?')) renderChallenge();
  else if (inTrap) renderTrap();
  else renderHome();
}

// ---------------------------------------------------------------- about

const REPO = 'https://github.com/Tommaiberone/HumanChess';

function renderAbout() {
  document.title = 'About — HumanChess';
  track('about');
  const app = $('#app');
  const section = (title, ...kids) => el('section', { class: 'card about' }, el('h2', {}, title), ...kids);
  const ext = (href, label) => el('a', { href, target: '_blank', rel: 'noopener' }, label);
  const clear = async () => {
    if (!confirm('Delete the reviews and games saved in this browser?')) return;
    try { localStorage.clear(); } catch { /* blocked */ }
    try {
      indexedDB.deleteDatabase('smartchess');
      for (const k of await caches.keys()) if (k.startsWith('smartchess-models')) await caches.delete(k);
    } catch { /* nothing saved */ }
    location.hash = '#/';
    location.reload();
  };
  app.replaceChildren(
    el('section', { class: 'hero' }, el('h1', {}, 'About HumanChess'),
      el('p', { class: 'muted' }, 'A game review that asks what a player like you can actually play, not only what a computer would.')),
    section('How it works',
      el('p', {}, 'For each key moment of your game you get three moves. ', el('b', {}, 'Best'), ' is what Stockfish plays. ',
        el('b', {}, 'Simplest'), ' is the move, within about 0.6 pawns of the best, that you can keep playing well at your own level. ',
        el('b', {}, 'Trickiest'), ' is the move, within about 1 pawn of the best, that scores best against a real opponent of their level.'),
      el('p', {}, 'Stockfish is the objective judge. Maia-3, a neural network trained on millions of human games, predicts which moves players of a given rating actually play. A search combines the two, and every explanation is written from those numbers.'),
      el('p', { class: 'muted small' }, 'This is a beta. The rating conversion from Chess.com to the Maia scale is approximate (e.g. Chess.com 1400 ≈ Maia 1700), and results come from a light version of the engines (Stockfish 19 lite, Maia-3 5M) so that they run in your browser.')),
    section('Privacy',
      el('p', {}, 'There is no account, no cookie and nothing stored on your device to recognise you. The analysis runs on your device, in your browser: your games are downloaded from Chess.com or Lichess by your own browser and are never sent to this site or anywhere else.'),
      STATS_URL ? el('p', {}, 'To know whether the site works for people, it counts visits anonymously: a fixed list of totals such as the page opened, the kind of device (phone, tablet or desktop), the browser language, a coarse origin (for example "reddit"), whether a review finished and about how long it took, and the kind of error. Never your name, your games or any text you type. To count a visitor once a day, a code made from your IP address and browser, mixed with the date and a secret, is kept for 48 hours and then deleted; the address itself is not stored, and the code cannot be linked from one day to the next. Nothing is sent if your browser asks not to be tracked (Do Not Track or Global Privacy Control).') : null,
      el('p', {}, 'The "challenge a friend" button under a key moment only copies a link that holds that one position and its three moves. Nothing is sent when you press it, and the rest of your game is not in the link.'),
      el('p', {}, 'The trap of the day keeps your results and your streak only in this browser. The moves you try are never sent',
        STATS_URL ? '; the anonymous totals count how many people open it, finish it, find the trap, press share, and had already played one before.' : '.'),
      el('p', {}, 'Reviews are saved only in this browser, so you do not wait twice. The first visit downloads about 26 MB of engine files, which are then cached.'),
      LLM_URL ? el('p', {}, 'The one exception is optional: if you press "rewrite with AI" under a review, the facts of each key moment (the position, the moves, the evaluations; no names, no account) are sent to a small proxy of this site and from there to Groq, which writes the explanations in prose. Nothing is sent unless you press it.') : null,
      el('button', { class: 'btn small', onclick: clear }, 'Delete everything saved in this browser')),
    section('Open source',
      el('p', {}, 'HumanChess is free software under the ', ext('https://www.gnu.org/licenses/agpl-3.0.html', 'GNU AGPL v3'), ': ',
        ext(REPO, 'source code'), '. It is built on ', ext('https://stockfishchess.org', 'Stockfish'), ' (GPL-3.0, WebAssembly build by ',
        ext('https://github.com/nmrugg/stockfish.js', 'stockfish.js'), '), ', ext('https://github.com/CSSLab/maia3', 'Maia-3'),
        ' (AGPL-3.0), ', ext('https://github.com/lichess-org/chessops', 'chessops'), ', ', ext('https://github.com/lichess-org/chessground', 'Chessground'),
        ' and ', ext('https://onnxruntime.ai', 'ONNX Runtime Web'), '.'),
      el('p', { class: 'muted small' }, 'Not affiliated with Chess.com or Lichess.')),
    el('p', {}, el('a', { class: 'btn', href: '#/' }, '← Back to games')),
  );
}

// ---------------------------------------------------------------- home

function pgnHeader(text, name) {
  const m = text.match(new RegExp(`^\\[${name}\\s+"([^"]+)"\\]`, 'm'));
  const val = m?.[1]?.trim();
  return val && val !== '?' ? val : '';
}

async function renderHome() {
  document.title = 'HumanChess — Human-aware chess reviews';
  const app = $('#app');
  let alive = true;
  let demoCg = null;
  let demoTimer = null;
  let onDemoResize = null;
  let demoTracked = false;
  const trackDemoOnce = () => { if (!demoTracked) { demoTracked = true; track('open.demo'); } };
  cleanup = () => {
    alive = false;
    clearInterval(demoTimer);
    if (onDemoResize) window.removeEventListener('resize', onDemoResize);
    demoCg?.destroy();
    demoCg = null;
  };

  const [cfg, demos, savedInitial] = await Promise.all([
    api('/api/config').catch(() => ({})),
    loadDemos(),
    BROWSER ? api('/api/games?source=saved').catch(() => []) : Promise.resolve([]),
  ]);
  if (!alive) return;

  const getUser = src => store.get(`user.${src}`, '') || (src === 'chess.com' ? store.get('user', '') || cfg.username || '' : '');
  const setUser = (src, val) => {
    store.set(`user.${src}`, val);
    if (src === 'chess.com') store.set('user', val);
  };

  let savedReviews = savedInitial || [];
  const sourcesList = () => {
    const base = BROWSER
      ? [['chess.com', 'Chess.com'], ['lichess', 'Lichess'], ['pgn', 'Paste PGN']]
      : [['chess.com', 'Chess.com']];
    if (BROWSER && savedReviews.length) base.push(['saved', `Saved (${savedReviews.length})`]);
    return base;
  };
  const TCS = [['rapid', 'Rapid'], ['blitz', 'Blitz'], ['bullet', 'Bullet'], ['daily', 'Daily'], ['', 'All']];

  let source = store.get('source', 'chess.com');
  if (!sourcesList().some(([v]) => v === source)) source = 'chess.com';
  let tc = store.get('tc', 'rapid');
  let onlyReviewed = false;
  let homeView = 'games'; // when games are loaded, switch cleanly between 'games' and 'demo'
  let loadedGames = [];
  let loadSeq = 0;

  // DOM slots for the adaptive home layout
  const shell = el('div', { class: 'home-shell' });
  const sourceTabs = el('div', { class: 'source-tabs', role: 'tablist', 'aria-label': 'Game source' });
  enableTabKeys(sourceTabs);
  const input = el('input', { class: 'input', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const clearBtn = el('button', {
    class: 'input-clear', type: 'button', title: 'Clear username', 'aria-label': 'Clear username', hidden: true,
    onclick: () => {
      input.value = '';
      setUser(source, '');
      onlyReviewed = false;
      loadedGames = [];
      notice.hidden = true;
      updateClear();
      syncLayout();
      list.replaceChildren();
      input.focus();
    },
  }, '×');
  const submitBtn = el('button', { class: 'btn primary', type: 'submit' }, 'Load games');
  const form = el('form', { class: 'user-form', onsubmit: e => { e.preventDefault(); load(true); } },
    el('div', { class: 'input-wrap' }, input, clearBtn), submitBtn);
  const hint = el('p', { class: 'muted small loader-hint' },
    BROWSER ? 'No account, no cookies. First analysis caches ~26 MB once (~1–2 min per game).' : 'Enter your Chess.com username to browse recent games.');
  const toolbar = el('div', { class: 'games-toolbar', hidden: true });
  const chips = el('div', { class: 'chips' });
  const countEl = el('span', { class: 'muted small games-count' });
  toolbar.append(chips, countEl);
  const notice = el('p', { class: 'notice small', hidden: true });
  const list = el('div', { class: 'game-list' });
  const accountPane = el('div', { class: 'source-pane' }, form, hint, toolbar, notice, list);

  // Unified PGN pane (inside the same card, with live White/Black detection, optional Elo + saved PGNs)
  let pgnColor = 'white';
  let userEloEdited = false;
  let oppEloEdited = false;
  const pgnText = el('textarea', {
    class: 'input pgn', rows: '5',
    placeholder: 'Paste a PGN from Chess.com, Lichess, or anywhere else:\n1. e4 e5 2. Nf3 Nc6 …',
    'aria-label': 'PGN',
  });
  const whiteLabel = el('span', {}, 'I played White');
  const blackLabel = el('span', {}, 'I played Black');
  const whiteBtn = el('button', { class: 'side-opt on', type: 'button', onclick: () => setPgnColor('white') },
    el('span', { class: 'piece-dot white' }), whiteLabel);
  const blackBtn = el('button', { class: 'side-opt', type: 'button', onclick: () => setPgnColor('black') },
    el('span', { class: 'piece-dot black' }), blackLabel);
  const sidePick = el('div', { class: 'side-pick', role: 'group', 'aria-label': 'Your side' }, whiteBtn, blackBtn);
  const userEloInput = el('input', {
    class: 'input elo-input', type: 'number', min: '100', max: '3500', step: '1',
    placeholder: 'auto (1700)', 'aria-label': 'Your rating (optional)',
  });
  const oppEloInput = el('input', {
    class: 'input elo-input', type: 'number', min: '100', max: '3500', step: '1',
    placeholder: 'auto', 'aria-label': 'Opponent rating (optional)',
  });
  userEloInput.addEventListener('input', () => { userEloEdited = !!userEloInput.value; });
  oppEloInput.addEventListener('input', () => { oppEloEdited = !!oppEloInput.value; });
  const eloRow = el('div', { class: 'pgn-elo-row' },
    el('label', { class: 'elo-field' }, el('span', { class: 'muted tiny' }, 'Your Elo (optional)'), userEloInput),
    el('label', { class: 'elo-field' }, el('span', { class: 'muted tiny' }, 'Opponent Elo'), oppEloInput));
  const pgnError = el('p', { class: 'error small', hidden: true });
  const savedPgnBox = el('div', { class: 'saved-pgns', hidden: true });

  function syncPgnEloFromHeaders() {
    const valid = v => (/^\d+$/.test(v) && Number(v) >= 100 && Number(v) <= 3500 ? v : '');
    const wNum = valid(pgnHeader(pgnText.value, 'WhiteElo'));
    const bNum = valid(pgnHeader(pgnText.value, 'BlackElo'));
    if (!userEloEdited) userEloInput.value = pgnColor === 'white' ? wNum : bNum;
    if (!oppEloEdited) oppEloInput.value = pgnColor === 'white' ? bNum : wNum;
  }

  function setPgnColor(c) {
    pgnColor = c;
    whiteBtn.classList.toggle('on', c === 'white');
    blackBtn.classList.toggle('on', c === 'black');
    syncPgnEloFromHeaders();
  }

  pgnText.addEventListener('input', () => {
    const w = pgnHeader(pgnText.value, 'White');
    const b = pgnHeader(pgnText.value, 'Black');
    whiteLabel.textContent = w ? `White · ${w}` : 'I played White';
    blackLabel.textContent = b ? `Black · ${b}` : 'I played Black';
    syncPgnEloFromHeaders();
  });

  const pgnForm = el('form', {
    class: 'pgn-form',
    onsubmit: async e => {
      e.preventDefault();
      pgnError.hidden = true;
      try {
        const body = { pgn: pgnText.value, user_color: pgnColor };
        if (userEloEdited && userEloInput.value) body.user_elo = Number(userEloInput.value);
        if (oppEloEdited && oppEloInput.value) body.opp_elo = Number(oppEloInput.value);
        const { id } = await post('/api/pgn', body);
        track('pgn.ok');
        location.hash = `#/game/${id}`;
      } catch (err) {
        track('pgn.fail');
        pgnError.textContent = err.message;
        pgnError.hidden = false;
      }
    },
  }, pgnText, eloRow, el('div', { class: 'pgn-row' }, sidePick, el('button', { class: 'btn primary', type: 'submit' }, 'Review this game')), pgnError);
  const pgnPane = el('div', { class: 'source-pane', hidden: true }, pgnForm, savedPgnBox);
  const savedPane = el('div', { class: 'source-pane', hidden: true });

  function updateClear() {
    clearBtn.hidden = !input.value.trim();
  }
  input.addEventListener('input', updateClear);

  function hasActiveUser() {
    return (source !== 'pgn' && source !== 'saved' && !!input.value.trim()) || (source === 'saved' && savedReviews.length > 0);
  }

  function syncLayout() {
    const active = hasActiveUser();
    if (!active) homeView = 'games';
    shell.classList.toggle('has-games', active);
    shell.classList.toggle('viewing-demo', active && homeView === 'demo');
    viewGamesBtn.classList.toggle('on', homeView === 'games');
    viewGamesBtn.setAttribute('aria-selected', String(homeView === 'games'));
    viewDemoBtn.classList.toggle('on', homeView === 'demo');
    viewDemoBtn.setAttribute('aria-selected', String(homeView === 'demo'));
    hint.hidden = active;
    toolbar.hidden = !active || source === 'saved';
    submitBtn.textContent = active ? 'Refresh' : 'Load games';
  }

  function drawChips() {
    const srcs = sourcesList();
    sourceTabs.style.setProperty('--tabs', String(srcs.length));
    sourceTabs.replaceChildren(...srcs.map(([v, label]) =>
      el('button', {
        class: 'source-tab' + (v === source ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(v === source),
        onclick: () => switchSource(v),
      }, label)));

    const reviewedCount = loadedGames.filter(g => g.review).length;
    if (!reviewedCount) onlyReviewed = false;
    const tcBtns = TCS.map(([v, label]) =>
      el('button', {
        class: 'chip' + (!onlyReviewed && v === tc ? ' on' : ''), type: 'button',
        onclick: () => { tc = v; onlyReviewed = false; store.set('tc', v); drawChips(); load(false); },
      }, label));
    if (reviewedCount > 0) {
      tcBtns.push(el('button', {
        class: 'chip chip-reviewed' + (onlyReviewed ? ' on' : ''), type: 'button',
        onclick: () => { onlyReviewed = !onlyReviewed; drawChips(); renderGameList(); },
      }, `Reviewed (${reviewedCount})`));
    }
    chips.replaceChildren(...tcBtns);

    const label = `${source === 'lichess' ? 'Lichess' : 'Chess.com'} username`;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    accountPane.hidden = source === 'pgn' || source === 'saved';
    pgnPane.hidden = source !== 'pgn';
    savedPane.hidden = source !== 'saved';
  }

  async function renderSavedTab() {
    if (!BROWSER) return;
    try {
      savedReviews = await api('/api/games?source=saved');
    } catch { savedReviews = []; }
    if (!alive) return;
    if (!savedReviews.length) {
      savedPane.replaceChildren(el('p', { class: 'muted small' }, 'No reviews saved in this browser yet.'));
      return;
    }
    savedPane.replaceChildren(
      el('p', { class: 'muted small saved-note' }, 'Games already analysed and cached in this browser — open instantly, no wait.'),
      el('div', { class: 'game-list' }, ...savedReviews.map(gameRow)));
  }

  async function loadSavedPgns() {
    if (!BROWSER) return;
    try {
      const saved = await api('/api/games?source=pgn');
      if (!alive) return;
      if (!saved.length) {
        savedPgnBox.hidden = true;
        savedPgnBox.replaceChildren();
        return;
      }
      savedPgnBox.hidden = false;
      savedPgnBox.replaceChildren(
        el('p', { class: 'muted tiny saved-pgns-label' }, 'Previously pasted games in this browser'),
        el('div', { class: 'game-list' }, ...saved.map(gameRow)),
      );
    } catch {
      savedPgnBox.hidden = true;
    }
  }

  function renderGameList() {
    const shown = onlyReviewed ? loadedGames.filter(g => g.review) : loadedGames;
    const tcName = TCS.find(([v]) => v === tc)?.[1]?.toLowerCase() || '';
    countEl.textContent = shown.length
      ? `${shown.length} ${onlyReviewed ? 'reviewed ' : tc ? `${tcName} ` : ''}${shown.length === 1 ? 'game' : 'games'}`
      : '';
    if (!shown.length) {
      const user = input.value.trim();
      const empty = el('div', { class: 'empty-list' },
        el('p', { class: 'muted' }, tc ? `No recent ${tcName} games found for ${user}.` : `No games found for ${user}.`),
        tc ? el('button', {
          class: 'btn soft small', type: 'button',
          onclick: () => { tc = ''; store.set('tc', ''); drawChips(); load(false); },
        }, 'Show all time controls') : null);
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...shown.map(gameRow));
  }

  async function load(autoFallback = false) {
    homeView = 'games';
    if (source === 'saved') {
      syncLayout();
      renderSavedTab();
      return;
    }
    if (source === 'pgn') {
      syncLayout();
      loadSavedPgns();
      return;
    }
    const user = input.value.trim();
    setUser(source, user);
    updateClear();
    notice.hidden = true;
    onlyReviewed = false;
    syncLayout();

    if (!user) {
      loadedGames = [];
      countEl.textContent = '';
      list.replaceChildren();
      return;
    }

    const seq = ++loadSeq;
    countEl.textContent = '';
    list.replaceChildren(...[1, 2, 3, 4].map(() => el('div', { class: 'game-row skeleton' })));
    try {
      let games = await api(`/api/games?user=${encodeURIComponent(user)}&time_class=${tc}&source=${encodeURIComponent(source)}`);
      if (!alive || seq !== loadSeq) return;
      // If a user searches a handle and has no games in the default time control, check All automatically.
      if (!games.length && autoFallback && tc) {
        const allGames = await api(`/api/games?user=${encodeURIComponent(user)}&time_class=&source=${encodeURIComponent(source)}`);
        if (!alive || seq !== loadSeq) return;
        if (allGames.length) {
          const prevLabel = TCS.find(([v]) => v === tc)?.[1]?.toLowerCase() || tc;
          tc = '';
          store.set('tc', '');
          games = allGames;
          notice.textContent = `No recent ${prevLabel} games — showing all time controls.`;
          notice.hidden = false;
        }
      }
      track(`list.${source === 'lichess' ? 'lichess' : 'chesscom'}.ok`);
      loadedGames = games;
      drawChips();
      renderGameList();
    } catch (e) {
      if (!alive || seq !== loadSeq) return;
      track(`list.${source === 'lichess' ? 'lichess' : 'chesscom'}.fail`);
      loadedGames = [];
      countEl.textContent = '';
      list.replaceChildren(el('div', { class: 'error-box' },
        el('p', { class: 'error' }, e.message),
        BROWSER ? el('button', { class: 'btn soft small', type: 'button', onclick: () => switchSource('pgn') }, 'Paste a PGN instead →') : null));
    }
  }

  function switchSource(next) {
    if (next === source) return;
    source = next;
    homeView = 'games';
    store.set('source', source);
    notice.hidden = true;
    onlyReviewed = false;
    loadedGames = [];
    if (source !== 'pgn' && source !== 'saved') {
      input.value = getUser(source);
      updateClear();
    }
    drawChips();
    syncLayout();
    if (source === 'saved') {
      renderSavedTab();
    } else if (source === 'pgn') {
      loadSavedPgns();
    } else if (input.value.trim()) {
      load(false);
    } else {
      countEl.textContent = '';
      list.replaceChildren();
    }
  }

  // Compact welcome hero (keeps the entire interactive demo visible above the fold)
  const keyBadge = (role, name, title) => el('span', { class: `key-badge k-${role}`, title },
    jIcon(role, 'sm'), el('b', {}, name));

  const hero = el('section', { class: 'hero' },
    el('h1', {}, 'Chess reviews for real humans, not Grandmasters'),
    el('p', { class: 'hero-lead muted' },
      'Engines dismiss practical moves because a GM would find 5 perfect replies in a row. HumanChess pairs Stockfish + Maia-3 for your actual Elo.'),
    el('div', { class: 'three-key-inline' },
      keyBadge('best', 'Best', 'The strongest move according to Stockfish'),
      keyBadge('simple', 'Simplest', 'Within ~0.6 pawns of best, easiest to play well at your level'),
      keyBadge('tricky', 'Trickiest', 'Within ~1 pawn of best, hardest for your opponent to answer'),
      el('a', { class: 'link small key-more', href: '#/about' }, 'How it works')));

  const demoWidget = demos.length ? buildDemoShowcase(demos, {
    setCg: cg => { demoCg = cg; },
    setTimer: t => { clearInterval(demoTimer); demoTimer = t; },
    setResize: fn => { onDemoResize = fn; window.addEventListener('resize', fn); },
    onEngage: trackDemoOnce,
  }) : null;
  const demoSection = demoWidget?.el || null;

  const setHomeView = next => {
    homeView = next;
    syncLayout();
    if (next === 'demo') {
      trackDemoOnce();
      requestAnimationFrame(() => demoWidget?.resize());
    }
  };
  const viewGamesBtn = el('button', {
    class: 'mode-btn on', type: 'button', role: 'tab', 'aria-selected': 'true',
    onclick: () => setHomeView('games'),
  }, 'Your games');
  const viewDemoBtn = el('button', {
    class: 'mode-btn mode-demo', type: 'button', role: 'tab', 'aria-selected': 'false',
    onclick: () => setHomeView('demo'),
  }, el('span', { class: 'mode-spark' }, '✦'), `Interactive demo (${demos.length})`);

  const modeSwitch = demoSection ? el('div', { class: 'mode-switch', role: 'tablist', 'aria-label': 'Home section' }, viewGamesBtn, viewDemoBtn) : null;
  if (modeSwitch) enableTabKeys(modeSwitch);

  const compactHead = el('div', { class: 'home-compact-head' },
    modeSwitch || el('h1', {}, 'Your games'),
    BROWSER ? el('span', { class: 'muted small compact-privacy' }, '🔒 Runs locally · your games never leave this browser') : null);

  const gamesCard = el('section', { class: 'card games-card' },
    el('div', { class: 'loader-head' },
      el('h2', {}, 'Review your own game'),
      BROWSER ? el('span', { class: 'privacy-pill' }, '🔒 In-browser · private') : null),
    sourcesList().length > 1 ? sourceTabs : null,
    accountPane,
    BROWSER ? pgnPane : null,
    BROWSER ? savedPane : null);

  const topBand = el('div', { class: 'home-top' }, hero, gamesCard);

  shell.append(trapBanner(), compactHead, topBand, demoSection);
  app.classList.add('home');
  app.replaceChildren(shell);
  demoWidget?.mount();

  // Initialize input & state
  if (source !== 'pgn' && source !== 'saved') {
    input.value = getUser(source);
    updateClear();
  }
  drawChips();
  syncLayout();
  if (source === 'saved') renderSavedTab();
  else if (source === 'pgn') loadSavedPgns();
  else if (input.value.trim()) load(false);
}

// Standalone interactive demo showcase: four curated club-level positions proving why
// Stockfish alone misses practical human advice. Never mixed into the user's game list.
function buildDemoShowcase(demos, hooks) {
  let idx = 0;
  let sel = 0;
  let playback = null; // { label, moves: [{uci, san, fen}], step }
  let cg = null;

  const tabs = el('div', { class: 'demo-tabs', role: 'tablist', 'aria-label': 'Demo situations' });
  enableTabKeys(tabs);
  const metaBar = el('div', { class: 'demo-meta' });
  const boardHost = el('div', { class: 'cg-host' });
  const boardBox = el('div', { class: 'demo-board' }, boardHost);
  const playbackBar = el('div', { class: 'demo-playback', hidden: true });
  const legendEl = el('div', { class: 'legend demo-legend' });
  const copyLinkBtn = el('button', {
    class: 'btn small copy-btn', type: 'button',
    onclick: () => copyText(copyLinkBtn, demoUrl(demos[idx].id), 'Link copied!'),
  }, 'Copy link');
  const exploreLink = el('a', { class: 'btn primary small demo-explore-btn', href: `#/demo/${demos[0].id}` }, 'Open full board →');
  const takeawayBox = el('div', { class: 'demo-takeaway' });
  const optionsBox = el('div', { class: 'demo-options' });
  const stageFoot = el('div', { class: 'demo-stage-foot muted tiny' });

  const defaultSelFor = d => {
    const groups = adviceGroups(d.advice);
    const i = groups.findIndex(g => g.roles.includes(d.default_role));
    return i >= 0 ? i : 0;
  };

  function stopPlayback() {
    hooks.setTimer(null);
    playback = null;
  }

  function sizeDemoBoard() {
    if (!cg) return;
    const stage = boardBox.closest('.demo-stage');
    if (!stage || stage.offsetParent === null) return;
    const stagePad = parseFloat(getComputedStyle(stage).paddingLeft) * 2 || 28;
    const colWidth = innerWidth <= 940
      ? Math.min(stage.clientWidth - stagePad, innerWidth - 52)
      : 356;
    const target = Math.min(colWidth - 12, innerWidth <= 940 ? 344 : 348);
    const dpr = devicePixelRatio || 1;
    const px = Math.floor((Math.max(220, target) * dpr) / 8) * 8 / dpr;
    boardBox.style.width = `${px}px`;
    boardBox.style.height = `${px}px`;
    cg.redrawAll();
  }

  function startPlayback(ucis, label) {
    hooks.onEngage();
    stopPlayback();
    const d = demos[idx];
    const chess = new Chess(d.fen);
    const moves = [];
    for (const u of ucis) {
      try {
        const mv = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
        moves.push({ uci: u, san: mv.san, fen: chess.fen() });
      } catch { break; }
    }
    if (!moves.length) return;
    playback = { label, moves, step: 0 };
    if (innerWidth <= 940) boardBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    renderBoard();
    renderPlayback();
    const timer = setInterval(() => {
      if (!playback || playback.step >= playback.moves.length) {
        hooks.setTimer(null);
        return;
      }
      playback.step += 1;
      tock(playback.moves[playback.step - 1]?.san);
      renderBoard();
      renderPlayback();
    }, 820);
    hooks.setTimer(timer);
  }

  function renderBoard() {
    const d = demos[idx];
    const groups = adviceGroups(d.advice);
    const prevPly = d.ply > 0 ? d.plies[d.ply - 1] : null;
    let fen = d.fen;
    let last = prevPly ? [prevPly.uci.slice(0, 2), prevPly.uci.slice(2, 4)] : undefined;
    let shapes = [];
    let used = new Set();

    if (playback && playback.step > 0) {
      const m = playback.moves[playback.step - 1];
      fen = m.fen;
      last = [m.uci.slice(0, 2), m.uci.slice(2, 4)];
    } else {
      ({ shapes, used } = boardShapes(groups, sel, null, null));
    }

    const chess = new Chess(fen);
    const turn = turnOf(fen);
    if (!cg) {
      cg = Chessground(boardHost, {
        fen,
        orientation: d.side,
        viewOnly: true,
        coordinates: true,
        animation: { enabled: true, duration: 200 },
        highlight: { lastMove: true, check: true },
        drawable: { enabled: false, visible: true, brushes: BOARD_BRUSHES },
      });
      hooks.setCg(cg);
      requestAnimationFrame(sizeDemoBoard);
    }
    cg.set({
      fen,
      orientation: d.side,
      lastMove: last,
      check: chess.inCheck() ? turn : false,
    });
    cg.setAutoShapes(shapes);
    legendEl.replaceChildren(...(used.size ? legendItems(used) : [el('span', { class: 'muted' }, 'Playing line preview')]));
  }

  function renderPlayback() {
    if (!playback) {
      playbackBar.hidden = true;
      playbackBar.replaceChildren();
      return;
    }
    playbackBar.hidden = false;
    const pb = playback;
    const stepBtn = (label, title, delta, off) => el('button', {
      class: 'icon-btn tiny', type: 'button', title, 'aria-label': title, disabled: off,
      onclick: () => {
        hooks.setTimer(null);
        pb.step = Math.max(0, Math.min(pb.moves.length, pb.step + delta));
        if (delta > 0 && pb.step > 0) tock(pb.moves[pb.step - 1].san);
        renderBoard();
        renderPlayback();
      },
    }, label);
    playbackBar.replaceChildren(
      el('div', { class: 'var-head' },
        el('b', { class: 'small' }, pb.label),
        el('div', { class: 'demo-pb-ctrls' },
          stepBtn('◀', 'Previous move', -1, pb.step <= 0),
          stepBtn('▶', 'Next move', 1, pb.step >= pb.moves.length),
          el('button', { class: 'btn small', type: 'button', onclick: () => { stopPlayback(); renderBoard(); renderPlayback(); } }, '↩ Reset'))),
      el('div', { class: 'var-moves' }, ...pb.moves.map((m, i) => el('button', {
        class: 'var-move' + (i === pb.step - 1 ? ' active' : ''), type: 'button',
        onclick: () => { hooks.setTimer(null); pb.step = i + 1; tock(m.san); renderBoard(); renderPlayback(); },
      }, m.san))),
    );
  }

  function renderOptions() {
    const d = demos[idx];
    const groups = adviceGroups(d.advice);
    const n = d.advice.narration || {};
    const rows = groups.map(({ c, roles }, i) => {
      const open = i === sel;
      const [primary, ...others] = roles;
      const head = el('button', {
        class: 'opt-head', type: 'button', 'aria-expanded': String(open),
        onclick: () => {
          hooks.onEngage();
          stopPlayback();
          sel = i;
          renderBoard();
          renderPlayback();
          renderOptions();
        },
      },
      el('span', { class: 'opt-icons' }, ...roles.map(r => jIcon(r))),
      el('span', { class: 'opt-roles' }, roles.map(r => ROLES[r].label).join(' · ')),
      el('span', { class: 'opt-move' }, el('b', { class: 'mv' }, c.san)),
      el('span', { class: 'opt-eval' }, c.eval));
      if (!open) return el('div', { class: `opt ${primary}` }, head);
      const traps = roles.includes('tricky') ? c.traps : null;
      return el('div', { class: `opt ${primary} open` }, head,
        el('div', { class: 'opt-body' },
          n[primary] ? el('p', {}, ...richText(n[primary])) : null,
          ...others.map(r => (n[r] ? el('p', { class: 'secondary' }, ...richText(n[r])) : null)),
          factsGrid([
            ['Engine eval', c.eval, 'Objective Stockfish score assuming perfect play from both sides.'],
            ['Vs best defense', c.at_your_level, 'Expected score if you play at your Elo against Stockfish’s best replies.'],
            ['Vs real human', c.vs_human, 'Expected score when both players play like humans of their Elo.'],
            c.opponent_error_prob > 0
              ? ['Opp. blunders', pct(c.opponent_error_prob), 'Estimated chance your opponent answers with a costly mistake.']
              : ['Human pick', pct(c.naturalness), 'How often players at your Elo choose this move according to Maia-3.'],
          ]),
          el('div', { class: 'opt-actions' },
            el('button', { class: 'link', type: 'button', onclick: () => startPlayback(c.line.uci, `${ROLES[primary].label}: ${c.move}`) }, '▶ Watch the line'),
            traps?.[0]?.punishment_uci
              ? el('button', { class: 'link', type: 'button', onclick: () => startPlayback([c.uci, traps[0].reply_uci, traps[0].punishment_uci], `Trap: ${c.move}`) }, '⚑ Watch the trap')
              : null)));
    });
    optionsBox.replaceChildren(
      el('div', { class: 'options-label' },
        el('span', {}, 'Compare the human & engine options'),
        el('span', { class: 'muted' }, 'engine eval')),
      el('div', { class: 'options' }, ...rows),
    );
  }

  function renderSituation() {
    const d = demos[idx];
    tabs.replaceChildren(...demos.map((item, i) =>
      el('button', {
        class: 'demo-tab' + (i === idx ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(i === idx),
        onclick: () => {
          if (i === idx) return;
          hooks.onEngage();
          stopPlayback();
          idx = i;
          sel = defaultSelFor(demos[idx]);
          renderSituation();
        },
      },
      el('span', { class: 'demo-tab-meta' },
        el('span', { class: 'demo-num' }, `${i + 1}`),
        el('span', { class: 'demo-tag' }, item.tag)),
      el('span', { class: 'demo-tab-title' }, item.short_title),
      el('span', { class: 'demo-tab-stat' }, item.stat))));

    metaBar.replaceChildren(
      el('span', { class: 'demo-side' },
        el('span', { class: `piece-dot ${d.side}` }),
        el('b', {}, `${SIDES[d.side]} to move`)),
      el('span', { class: 'muted small' }, d.opening),
      el('span', { class: 'tag' }, d.elo_label));

    takeawayBox.replaceChildren(
      el('h3', {}, d.title),
      el('p', {}, ...richText(d.takeaway)));

    exploreLink.href = `#/demo/${d.id}`;
    stageFoot.replaceChildren(
      el('span', {}, 'Verified with Stockfish + Maia-3 · '),
      el('a', { class: 'link tiny', href: `#/demo/${d.id}` }, 'Move pieces & test your own ideas →'));

    renderBoard();
    renderPlayback();
    renderOptions();
  }

  sel = defaultSelFor(demos[0]);
  const section = el('section', { class: 'demo-section demo-featured', 'aria-label': 'Interactive examples' },
    el('div', { class: 'demo-head' },
      el('div', { class: 'demo-head-text' },
        el('span', { class: 'kicker' }, '✦ Interactive demo · 4 real positions'),
        el('h2', {}, 'Where Stockfish misses the human move')),
      el('div', { class: 'demo-head-actions' }, copyLinkBtn, exploreLink)),
    tabs,
    el('div', { class: 'demo-stage' },
      el('div', { class: 'demo-board-col' },
        metaBar,
        boardBox,
        playbackBar,
        legendEl),
      el('div', { class: 'demo-detail-col' },
        takeawayBox,
        optionsBox,
        stageFoot)));

  hooks.setResize(sizeDemoBoard);
  return {
    el: section,
    mount: () => { renderSituation(); requestAnimationFrame(sizeDemoBoard); },
    resize: sizeDemoBoard,
  };
}

function gameRow(g) {
  const result = { win: ['W', 'Win'], loss: ['L', 'Loss'], draw: ['=', 'Draw'] }[g.result];
  const r = g.review;
  const side = r
    ? [
      el('span', { class: 'tag ok' }, `accuracy ${r.accuracy?.toFixed(1) ?? '–'}`),
      el('span', { class: 'game-moments small' },
        r.mistakes ? el('span', { class: 'gm-mistake', title: 'Mistakes to review' }, `${KINDS.mistake.icon} ${r.mistakes} ${r.mistakes === 1 ? 'mistake' : 'mistakes'}`) : null,
        r.choices ? el('span', { class: 'gm-choice', title: 'Practical choices' }, `${KINDS.choice.icon} ${r.choices} ${r.choices === 1 ? 'choice' : 'choices'}`) : null,
        !r.mistakes && !r.choices ? el('span', { class: 'muted' }, 'clean game') : null),
    ]
    : [
      el('span', { class: 'tag action' }, 'Review →'),
      g.user_rating ? el('span', { class: 'muted small' }, `you ${g.user_rating}`) : null,
    ];
  return el('a', { class: `game-row r-${g.result}`, href: `#/game/${g.id}` },
    el('span', { class: 'result-badge', title: result[1] }, result[0]),
    el('span', { class: 'game-main' },
      el('span', { class: 'game-title' },
        el('span', { class: `piece-dot ${g.user_color}`, title: g.user_color === 'white' ? 'you had White' : 'you had Black' }),
        'vs ', el('b', {}, g.opponent), g.opponent_rating ? el('span', { class: 'muted' }, ` (${g.opponent_rating})`) : null),
      el('span', { class: 'game-sub muted' }, [g.opening, tcLabel(g.time_control), whenLabel(g.end_time)].filter(Boolean).join(' · '))),
    el('span', { class: 'game-side' }, ...side),
  );
}

// ---------------------------------------------------------------- review state

function positionFen(i) {
  return i === 0 ? S.startFen : S.plies[i - 1].fen_after;
}

function currentFen() {
  const v = S.variation;
  if (!v) return positionFen(S.cur);
  return v.idx === 0 ? positionFen(v.base) : v.moves[v.idx - 1].fen;
}

function currentHistory() {
  const v = S.variation;
  const base = v ? v.base : S.cur;
  const moves = S.plies.slice(0, base).map(p => p.uci);
  if (v) moves.push(...v.moves.slice(0, v.idx).map(m => m.uci));
  return moves;
}

function lastMove() {
  const v = S.variation;
  if (v && v.idx > 0) {
    const m = v.moves[v.idx - 1];
    return [m.uci.slice(0, 2), m.uci.slice(2, 4)];
  }
  const i = v ? v.base : S.cur;
  if (i === 0) return undefined;
  const u = S.plies[i - 1].uci;
  return [u.slice(0, 2), u.slice(2, 4)];
}

function criticalAt(i) {
  return S.review?.critical?.[String(i)] || null;
}

function kindOf(p) {
  return p.critical ? (p.critical_kind || 'mistake') : null;
}

function moments() {
  return S.plies.filter(p => p.critical);
}

// Advice for the position on the board: a key moment of the review, or an
// on-demand analysis of any position (including variations).
function currentAdvice() {
  if (!S.variation) {
    const c = criticalAt(S.cur);
    if (c) return { ...c, critical: true };
  }
  return S.analyses.get(currentHistory().join(' ')) || null;
}

function dests(fen) {
  const chess = new Chess(fen);
  const map = new Map();
  for (const m of chess.moves({ verbose: true })) {
    if (!map.has(m.from)) map.set(m.from, []);
    map.get(m.from).push(m.to);
  }
  return map;
}

// ---------------------------------------------------------------- demo explorer

async function renderDemo(id) {
  const app = $('#app');
  const demos = await loadDemos();
  if (!demos.length) {
    app.replaceChildren(el('div', { class: 'card' }, el('p', { class: 'error' }, 'Demo examples are unavailable.'), el('a', { class: 'btn', href: '#/' }, '← Back to home')));
    return;
  }
  const demoIdx = Math.max(0, demos.findIndex(d => d.id === id));
  const demo = demos[demoIdx];
  document.title = `${demo.short_title} — HumanChess`;
  Object.assign(S, {
    id: demo.id, isDemo: true, demo, demos, demoIdx,
    user: 'You', review: null, cur: demo.ply, variation: null, analyses: new Map(),
    job: null, posJob: null, narrJob: null, hint: null, sel: null, autoplay: null, alive: true, cg: null, sub: 0,
  });
  cleanup = () => {
    S.alive = false;
    clearInterval(S.autoplay);
    S.cg?.destroy();
    S.cg = null;
  };
  track('open.demo');
  S.meta = {
    id: demo.id,
    demo: true,
    title: demo.title,
    opening: demo.opening,
    user_color: demo.side,
    username: 'You',
    user_rating: demo.user_elo,
    opponent: 'Club opponent',
    opponent_rating: demo.opp_elo,
    user_maia_elo: demo.user_elo,
    opp_maia_elo: demo.opp_elo,
    source: 'demo',
    url: null,
  };
  S.src = 'demo';
  S.startFen = demo.start_fen;
  S.plies = demo.plies;
  S.orientation = demo.side;
  S.review = {
    game: { user_color: demo.side, opening: demo.opening },
    accuracy: {},
    plies: demo.plies,
    critical: { [String(demo.ply)]: demo.advice },
  };
  buildLayout(app);
  S.tab = 'coach';
  updateTabs();
  update();
}

// ---------------------------------------------------------------- challenge link

// The link for one key moment: the position and the three moves, so a friend can try to find the
// trickiest one. On the public site it points at the site's own address.
const challengeUrl = c => new URL(`${BROWSER ? './?from=challenge' : ''}${challengeHash(c)}`, location.href.split('#')[0]).href;

function challengeButton(f) {
  const c = { fen: f.fen, best: f.best?.uci, simple: f.simple?.uci, tricky: f.tricky?.uci };
  if (!f.fen || !worthChallenging(c)) return null;
  const btn = el('button', {
    class: 'link tiny', type: 'button',
    title: 'Copies a link with this position and nothing else from your game',
    onclick: () => copyText(btn, challengeUrl(c), 'Link copied!'),
  }, ' · challenge a friend');
  return btn;
}

function renderChallenge() {
  cleanup();
  cleanup = () => {};
  const c = parseChallenge(location.hash, Chess);
  const app = $('#app');
  document.title = 'Find the trickiest move — HumanChess';
  if (!c) {
    app.replaceChildren(el('div', { class: 'card' },
      el('p', { class: 'error' }, 'This challenge link is not valid.'), el('a', { class: 'btn', href: '#/' }, '← Back to home')));
    return;
  }
  const side = c.side === 'white' ? 'White' : 'Black';
  const NAMES = { best: 'Best', simple: 'Simplest', tricky: 'Trickiest' };
  const result = el('div', { class: 'challenge-result', 'aria-live': 'polite' });
  const board = el('div', { class: 'challenge-board' });
  const dests = new Map();
  for (const m of new Chess(c.fen).moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) || []), m.to]);
  let cg = null;
  const shapes = () => Object.entries(c.moves).map(([role, uci]) => ({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: role }));
  const reveal = (played) => {
    const mine = played ? rolesOf(c.moves, played) : [];
    const rows = Object.entries(c.san).map(([role, san]) => el('li', {}, el('b', {}, `${NAMES[role]}: `), san));
    const verdict = !played ? 'Here are the three moves.'
      : mine.includes('tricky') ? 'You found the trickiest move.'
      : mine.includes('best') ? 'That is the best move, but not the trickiest.'
      : mine.includes('simple') ? 'That is the simplest move of the three.'
      : 'Not one of the three, but you can try again.';
    cg.set({ movable: { color: undefined } });
    cg.setAutoShapes(shapes());
    result.replaceChildren(
      el('p', {}, el('b', {}, verdict)),
      el('ul', { class: 'challenge-list' }, rows),
      el('p', { class: 'muted small' }, 'Best is what Stockfish plays. Simplest is easiest to keep playing well at club level. Trickiest scores best against a real opponent of that level.'),
      el('p', {}, el('button', { class: 'btn small', type: 'button', onclick: () => renderChallenge() }, 'Try again'), ' ',
        el('a', { class: 'btn primary small', href: '#/' }, 'Review your own game')));
  };
  const onMove = (orig, dest) => {
    let mv;
    try { mv = new Chess(c.fen).move({ from: orig, to: dest, promotion: 'q' }); } catch { return reveal(null); }
    reveal(mv.from + mv.to + (mv.promotion || ''));
  };
  app.replaceChildren(el('main', { class: 'challenge' },
    el('h1', {}, `${side} to move. Find the trickiest move.`),
    el('p', { class: 'muted' }, 'Move a piece on the board. Then you will see the best, the simplest and the trickiest move for this position.'),
    board, result,
    el('p', {}, el('button', { class: 'btn small', type: 'button', onclick: () => reveal(null) }, 'Show me the three moves')),
    el('p', { class: 'muted small' }, 'HumanChess reviews your games for free, in your browser: no account, and your games are not uploaded. ',
      el('a', { href: '#/' }, 'Try it on a game of yours'))));
  cg = Chessground(board, {
    fen: c.fen, orientation: c.side, turnColor: c.side, coordinates: true,
    movable: { free: false, color: c.side, dests, showDests: true, events: { after: onMove } },
    premovable: { enabled: false },
    drawable: { enabled: false, visible: true, brushes: BOARD_BRUSHES },
  });
  cleanup = () => { cg?.destroy(); cg = null; };
}

// ---------------------------------------------------------------- trap of the day

const trapUrl = n => new URL(`${BROWSER ? 'trap.html?from=trap' : ''}#/trap/${n}`, location.href.split('#')[0]).href;

/** The line at the top of the home page. */
function trapBanner() {
  const today = trapNumber();
  const mine = store.get('trap', null)?.done?.[today];
  return el('a', { class: 'trap-banner', href: '#/trap' },
    jIcon('tricky', 'sm'),
    el('span', { class: 'trap-banner-text' }, el('b', {}, `Trap of the day #${today}`), ' ',
      el('span', { class: 'muted' }, mine ? 'Played. A new one tomorrow.' : 'Find the good move most players answer badly.')),
    el('span', { class: 'trap-banner-go' }, mine ? 'Result' : 'Play'));
}

async function renderTrap() {
  let alive = true;
  let cg = null;
  let timers = [];
  const later = (fn, ms) => timers.push(setTimeout(fn, ms));
  const stop = () => { timers.forEach(clearTimeout); timers = []; };
  let clock = 0;
  cleanup = () => { alive = false; stop(); clearInterval(clock); cg?.destroy(); cg = null; };

  const today = trapNumber();
  const n = numberFromHash(location.hash, today);
  document.title = `Trap of the day #${n} — HumanChess`;
  const app = $('#app');
  const traps = await loadTraps();
  if (!alive) return;
  if (!traps.length) {
    app.replaceChildren(el('div', { class: 'card' }, el('p', { class: 'error' }, 'The trap could not be loaded. Check your connection.'),
      el('button', { class: 'btn', type: 'button', onclick: route }, 'Try again')));
    return;
  }

  const trap = pickTrap(traps, n);
  const side = turnOf(trap.fen);
  const Side = side === 'white' ? 'White' : 'Black';
  const Other = side === 'white' ? 'Black' : 'White';
  const saved = () => store.get('trap', {});
  const before = saved().done?.[n];
  let tries = before ? [...before.t] : [];
  let over = !!before;
  const play = (fen, uci) => {
    const c = new Chess(fen);
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
    return { fen: c.fen(), san: m.san, uci: m.from + m.to + (m.promotion || ''), check: c.inCheck() };
  };
  const sanOf = uci => play(trap.fen, uci).san;
  const arrow = (uci, brush) => ({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush });

  track('trap.view');
  if (Object.keys(saved().done || {}).length) track('trap.back');

  const board = el('div', { class: 'trap-board' });
  const slots = el('div', { class: 'trap-tries', 'aria-hidden': 'true' });
  const panel = el('div', { class: 'trap-panel', 'aria-live': 'polite' });
  const fill = (...kids) => panel.replaceChildren(...kids.filter(Boolean));

  function drawSlots() {
    slots.replaceChildren(...Array.from({ length: TRIES }, (_, i) =>
      el('i', { class: tries[i] ? `t-${judge(trap, tries[i]).kind}` : '' })));
  }

  function resetBoard() {
    const dests = new Map();
    if (!over) for (const m of new Chess(trap.fen).moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) || []), m.to]);
    cg.set({ fen: trap.fen, turnColor: side, lastMove: undefined, check: false, movable: { color: over ? undefined : side, dests } });
  }

  const tryLine = uci => {
    const j = judge(trap, uci);
    return el('li', { class: `t-${j.kind}` }, el('b', {}, sanOf(uci)), ' ',
      j.kind === 'trap' ? 'is the trap.'
        : j.kind === 'sound' ? `is a good move, but ${j.fall < 3 ? 'hardly any' : `only ${j.fall}% of`} ${LEVEL}s go wrong after it.`
        : `costs too much: about ${j.loss} points of winning chances.`);
  };

  function drawPlaying(note = '') {
    const left = TRIES - tries.length;
    fill(
      el('p', { class: 'trap-task' }, `${Side} to move. Find the good move that most ${LEVEL}-rated players would answer badly.`),
      tries.length ? el('ul', { class: 'trap-list' }, tries.map(tryLine)) : el('p', { class: 'muted' },
        'It must stay within about a pawn of the best move: a cheap trick that loses does not count.'),
      note ? el('p', { class: 'muted' }, note) : null,
      el('div', { class: 'trap-actions' },
        el('span', { class: 'muted' }, left === 1 ? 'Last try' : `${left} tries left`),
        el('button', { class: 'link', type: 'button', onclick: () => finish(false) }, 'Show me the trap')));
  }

  function finish(found) {
    over = true;
    store.set('trap', record(saved(), { n, today, tries, found }));
    track('trap.done');
    if (found) track('trap.found');
    drawSlots();
    resetBoard();
    drawResult();
    later(playTrap, 500);
  }

  // The trap on the board: the move, the reply most players fall for, and the punishment.
  function playTrap() {
    stop();
    let fen = trap.fen;
    const steps = [trap.trap, trap.bait];
    let c = new Chess(play(play(fen, trap.trap).fen, trap.bait).fen);
    for (const san of trap.punish) { const m = c.move(san); steps.push(m.from + m.to + (m.promotion || '')); }
    cg.set({ fen: trap.fen, lastMove: undefined, check: false });
    cg.setAutoShapes([arrow(trap.trap, 'tricky')]);
    steps.forEach((uci, i) => later(() => {
      const r = play(fen, uci);
      fen = r.fen;
      cg.set({ fen, lastMove: [uci.slice(0, 2), uci.slice(2, 4)], turnColor: turnOf(fen), check: r.check });
      cg.setAutoShapes(i === 1 ? [arrow(uci, 'played')] : []);
      tock(r.san);
    }, 900 + i * 1100));
  }

  function drawResult() {
    const { f: found } = saved().done[n];
    const afterTrap = play(trap.fen, trap.trap);
    const baitSan = play(afterTrap.fen, trap.bait).san;
    const rightSan = play(afterTrap.fen, trap.right).san;
    const share = el('button', { class: 'btn primary', type: 'button', onclick: async () => {
      track('trap.share');
      const text = shareText({ n, trap, tries, found, url: trapUrl(n) });
      // The phone's own share sheet; anywhere else the text is copied.
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; }
      }
      copyText(share, text, 'Copied, now paste it');
    } }, 'Challenge a friend');
    const streak = currentStreak(saved(), today);
    const count = Object.keys(saved().done).length;
    const left = el('span', {}, untilMidnight());
    clearInterval(clock);
    clock = setInterval(() => { if (trapNumber() !== today) route(); else left.textContent = untilMidnight(); }, 20_000);
    const levels = LEVELS.map((lv, i) => el('div', { class: `trap-level${lv === LEVEL ? ' on' : ''}` },
      el('span', {}, lv), el('i', {}, el('b', { style: `width:${Math.max(2, trap.falls[i])}%` })), el('span', {}, `${trap.falls[i]}%`)));
    fill(
      el('h2', {}, found ? (tries.length === 1 ? 'Found it at once.' : 'You found the trap.') : 'This one got away.'),
      el('p', {}, el('b', {}, afterTrap.san), ` would catch ${fallAt(trap)}% of ${LEVEL}-rated players. The tempting reply is `, el('b', {}, baitSan),
        `, played by ${trap.bait_share}%, and it runs into `, el('b', {}, trap.punish[0]),
        `: ${Other} drops about ${trap.drop} points of winning chances. The right answer was `, el('b', {}, rightSan), '.'),
      trap.best !== trap.trap ? el('p', { class: 'muted' }, 'A computer would play ', el('b', {}, sanOf(trap.best)), ' instead',
        trap.cost >= 1 ? `, about ${Math.round(trap.cost)} ${Math.round(trap.cost) === 1 ? 'point' : 'points'} better on paper.` : ', with hardly any difference.') : null,
      el('div', { class: 'trap-actions' }, share,
        el('button', { class: 'btn', type: 'button', onclick: playTrap }, 'Watch it again')),
      el('p', { class: 'trap-share-line', 'aria-label': `${tries.length} tries, ${found ? 'found' : 'not found'}` }, tiles(trap, tries, found)),
      el('h3', {}, 'Who would fall for it, by rating'),
      el('div', { class: 'trap-levels' }, levels),
      el('p', { class: 'muted small' }, 'Estimated with Maia-3, a model trained on human games, on the Lichess blitz scale. These are predictions, not a count of real players.'),
      tries.length ? el('details', {}, el('summary', {}, 'Your tries'), el('ul', { class: 'trap-list' }, tries.map(tryLine))) : null,
      n === today
        ? el('p', { class: 'trap-foot' }, 'Next trap in ', left, `. Played ${count}`, streak > 1 ? `, streak ${streak}` : '', '.')
        : el('p', { class: 'trap-foot' }, el('a', { href: '#/trap' }, `Play today’s trap, #${today}`)),
      el('p', {}, 'Your own games have moments like this. ', el('a', { href: '#/' }, 'Review one of yours, free')));
  }

  function onMove(orig, dest) {
    if (over) return;
    const uci = play(trap.fen, orig + dest).uci;
    if (tries.includes(uci)) {
      drawPlaying(`You already tried ${sanOf(uci)}.`);
      later(resetBoard, 350);
      return;
    }
    tries.push(uci);
    tock(sanOf(uci));
    if (uci === trap.trap) return finish(true);
    if (tries.length >= TRIES) return finish(false);
    drawSlots();
    drawPlaying();
    later(resetBoard, 700);
  }

  const earlier = Array.from({ length: Math.min(today, 30) }, (_, i) => today - i).filter(k => k !== n);
  app.replaceChildren(el('div', { class: 'trap' },
    el('div', { class: 'trap-head' }, el('h1', {}, `Trap of the day #${n}`), slots),
    board, panel,
    earlier.length ? el('details', { class: 'trap-earlier' }, el('summary', {}, 'Other traps'),
      el('p', {}, earlier.map(k => el('a', { class: `chip${saved().done?.[k] ? ' on' : ''}`, href: `#/trap/${k}` }, `#${k}`)))) : null));
  drawSlots();
  cg = Chessground(board, {
    fen: trap.fen, orientation: side, turnColor: side, coordinates: true,
    movable: { free: false, color: side, dests: new Map(), showDests: true, events: { after: onMove } },
    premovable: { enabled: false },
    drawable: { enabled: false, visible: true, brushes: BOARD_BRUSHES },
  });
  resetBoard();
  if (over) { drawResult(); cg.setAutoShapes([arrow(trap.trap, 'tricky')]); } else drawPlaying();
}

// ---------------------------------------------------------------- review view

async function renderReview(id, startPly = 0) {
  document.title = 'Review — HumanChess';
  const app = $('#app');
  Object.assign(S, {
    id, isDemo: false, demo: null, demos: null, demoIdx: 0,
    user: store.get(`user.${store.get('source', 'chess.com')}`, '') || store.get('user', ''),
    review: null, cur: 0, variation: null, analyses: new Map(),
    job: null, posJob: null, narrJob: null, hint: null, sel: null, autoplay: null, alive: true, cg: null, sub: 0,
  });
  cleanup = () => {
    S.alive = false;
    clearInterval(S.autoplay);
    if (BROWSER) {
      if (S.job?.id && !['done', 'error', 'cancelled'].includes(S.job.status)) {
        api(`/api/jobs/${S.job.id}`, { method: 'DELETE' }).catch(() => {});
      }
      if (S.posJob?.job?.id && !['done', 'error', 'cancelled'].includes(S.posJob.job.status)) {
        api(`/api/jobs/${S.posJob.job.id}`, { method: 'DELETE' }).catch(() => {});
      }
    }
    // Chessground keeps redrawing its arrows when its element goes away, and prints NaN errors.
    S.cg?.destroy();
    S.cg = null;
  };

  app.replaceChildren(el('div', { class: 'card loading' }, spinner(), ' Opening the game…'));
  let game;
  try {
    game = await api(`/api/games/${id}?user=${encodeURIComponent(S.user)}`);
  } catch (e) {
    app.replaceChildren(el('div', { class: 'card' }, el('p', { class: 'error' }, e.message), el('a', { class: 'btn', href: '#/' }, '← Back to games')));
    return;
  }
  S.meta = game.summary;
  S.src = S.meta.demo ? 'demo' : S.meta.source === 'lichess' ? 'lichess' : S.meta.source === 'pgn' ? 'pgn' : 'chesscom';
  track(`open.${S.src}`);
  S.user = S.meta.username || S.user;
  document.title = `${S.user} vs ${S.meta.opponent} — HumanChess`;
  S.startFen = game.start_fen;
  S.plies = game.plies;
  S.orientation = S.meta.user_color;
  S.cur = Math.min(startPly, S.plies.length);
  buildLayout(app);

  // Only a game without a review starts one: any other failure is shown as is.
  let review = null;
  try {
    review = await api(`/api/reviews/${id}?user=${encodeURIComponent(S.user)}`);
  } catch (e) {
    if (e.status === 404) runReviewJob();
    else S.job = { status: 'error', error: e.message };
  }
  if (review) setReview(review);
  update();
}

function setReview(review) {
  S.review = review;
  S.plies = review.plies;
  S.dom.summary.replaceChildren();
  buildMoveList();
  buildGraph();
}

async function pollJob(job, onTick) {
  while (S.alive && !['done', 'error', 'cancelled'].includes(job.status)) {
    onTick(job);
    await sleep(job.kind === 'position' ? 1000 : 1500);
    if (!S.alive) return job;
    job = await api(`/api/jobs/${job.id}`);
  }
  return job;
}

// What went wrong, in four words for the counters (the message itself is never sent).
const failKind = msg => /memory|allocation|out of/i.test(msg) ? 'mem' : /download|network|fetch|reach|load/i.test(msg) ? 'net'
  : /engine|wasm|webassembly|onnx|worker/i.test(msg) ? 'engine' : 'other';
const secsSince = t => (Date.now() - t) / 1000;
const SECS = [30, 60, 120, 300];

async function runReviewJob() {
  const t0 = Date.now();
  track(`review_start.${S.src}`);
  track(`review_start.elo.${bucket(S.meta.user_maia_elo, [1000, 1400, 1800, 2200])}`);
  try {
    const job = await pollJob(await post(`/api/reviews/${S.id}?user=${encodeURIComponent(S.user)}`), j => { S.job = j; updateCoach(); });
    S.job = job;
    if (job.status === 'done') {
      track('review_done');
      track(`review_done.secs.${bucket(secsSince(t0), SECS)}`);
      track(`review_done.plies.${bucket(job.result?.plies?.length ?? 0, [40, 80, 120])}`);
    } else if (job.status === 'error') {
      track(`review_fail.${failKind(job.error || '')}`);
    } else {
      track('review_abandon'); // left while it was still analysing
      track(`review_abandon.secs.${bucket(secsSince(t0), SECS)}`);
    }
    if (S.alive && job.status === 'done') setReview(job.result);
  } catch (e) {
    track(`review_fail.${failKind(e.message || '')}`);
    S.job = { status: 'error', error: e.message };
  }
  update();
}

async function runPositionJob() {
  track('explore'); // the visitor analysed a position of their own
  const key = currentHistory().join(' ');
  const userTurn = turnOf(currentFen()) === S.meta.user_color;
  const body = {
    start_fen: S.startFen,
    moves: currentHistory(),
    user_elo: userTurn ? S.meta.user_maia_elo : S.meta.opp_maia_elo,
    opp_elo: userTurn ? S.meta.opp_maia_elo : S.meta.user_maia_elo,
  };
  try {
    const job = await pollJob(await post('/api/positions', body), j => { S.posJob = { key, job: j }; updateCoach(); });
    S.posJob = { key, job };
    if (job.status === 'done') S.analyses.set(key, job.result);
  } catch (e) {
    S.posJob = { key, job: { status: 'error', error: e.message } };
  }
  update();
}

async function runNarrationJob() {
  track('ai_start');
  try {
    const job = await pollJob(await post(`/api/reviews/${S.id}/narrations`), j => { S.narrJob = j; updateCoach(); });
    S.narrJob = job.notice ? { status: 'error', error: job.notice } : null;
    track(job.notice || /busy|too many|limit/i.test(job.error || '') ? 'ai_busy' : job.status === 'done' ? 'ai_ok' : 'ai_fail');
    if (job.status === 'done') setReview(job.result);
  } catch (e) {
    track(/busy|too many|limit/i.test(e.message || '') ? 'ai_busy' : 'ai_fail');
    S.narrJob = { status: 'error', error: e.message };
  }
  update();
}

function buildLayout(app) {
  S.dom = {};
  const d = S.dom;
  d.top = el('div', { class: 'player top' });
  d.bottom = el('div', { class: 'player bottom' });
  d.evalFill = el('div', { class: 'evalbar-fill' });
  d.evalLabel = el('span', { class: 'evalbar-label' });
  d.evalbar = el('div', { class: 'evalbar', title: 'Evaluation (Stockfish)' }, d.evalFill, d.evalLabel);
  d.cg = el('div', { class: 'cg-host' });
  // Outside .board, whose overflow is hidden: a badge may stick out past the edge.
  d.badges = el('div', { class: 'board-badges', 'aria-hidden': 'true' });
  d.legend = el('div', { class: 'legend' });
  d.coach = el('div', { class: 'coach', 'aria-live': 'polite' });
  d.summary = el('div', { class: 'summary' });
  d.graph = el('div', { class: 'graph' });
  d.moves = el('div', { class: 'moves' });
  d.sound = el('button', { class: 'icon-btn hide-compact', title: 'Move sounds', 'aria-label': 'Move sounds', onclick: toggleSound });
  const tab = (key, label) => el('button', { class: 'tab', type: 'button', role: 'tab', onclick: () => setTab(key) }, label);
  d.tabs = { coach: tab('coach', 'Coach'), moves: tab('moves', 'Moves') };
  const tabBar = el('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Review panel' }, d.tabs.coach, d.tabs.moves);
  enableTabKeys(tabBar);
  const copyFenBtn = el('button', {
    class: 'btn small copy-btn', type: 'button',
    onclick: () => copyText(copyFenBtn, currentFen(), 'FEN copied!'),
  }, 'Copy FEN');
  d.panes = {
    coach: el('div', { class: 'pane', role: 'tabpanel' }, d.coach),
    moves: el('div', { class: 'pane', role: 'tabpanel' },
      el('div', { class: 'moves-tools' }, copyFenBtn),
      d.moves,
      el('p', { class: 'muted tiny keys' }, 'Keys: ← → moves · N/P key moments · 1/2/3 options · F flip · Esc back to the game')),
  };
  d.panesBox = el('div', { class: 'panes' }, d.panes.coach, d.panes.moves);
  S.tab = store.get('tab', 'coach');

  const btn = (label, title, fn, cls = 'icon-btn') => el('button', { class: cls, title, 'aria-label': title, onclick: fn }, label);
  const controls = el('div', { class: 'controls' },
    el('div', { class: 'ctrl-group' },
      btn('⏮', 'Start (Home)', () => go(0), 'icon-btn hide-compact'),
      btn('◀', 'Back (←)', () => step(-1)),
      btn('▶', 'Forward (→)', () => step(1)),
      btn('⏭', 'Last move (End)', () => go(S.plies.length), 'icon-btn hide-compact')),
    el('div', { class: 'ctrl-group' },
      btn(S.isDemo ? '◀ Example' : '◀ Moment', S.isDemo ? 'Previous example (P)' : 'Previous key moment (P)', () => jumpMoment(-1), 'icon-btn wide'),
      btn(S.isDemo ? 'Example ▶' : 'Moment ▶', S.isDemo ? 'Next example (N)' : 'Next key moment (N)', () => jumpMoment(1), 'icon-btn wide')),
    el('div', { class: 'ctrl-group' },
      btn('⇅', 'Flip the board (F)', flip),
      btn('☰', 'Move list', () => setTab(S.tab === 'moves' ? 'coach' : 'moves'), 'icon-btn compact-only'),
      d.sound));

  const opening = S.isDemo
    ? `${S.demo.opening} · ${S.demo.elo_label}`
    : [S.meta.opening, tcLabel(S.meta.time_control), whenLabel(S.meta.end_time)].filter(Boolean).join(' · ');
  const backText = S.isDemo ? '← home' : '← games';
  const extLabel = S.meta.source === 'lichess' ? 'on Lichess ↗' : 'on Chess.com ↗';
  const demoCopyBtn = S.isDemo ? el('button', {
    class: 'link small', type: 'button',
    onclick: () => copyText(demoCopyBtn, demoUrl(S.demo.id), 'Link copied!'),
  }, 'Copy link') : null;
  app.replaceChildren(
    el('div', { class: 'review' + (S.isDemo ? ' demo-review' : '') },
      el('section', { class: 'board-col' },
        el('a', { class: 'back back-compact compact-only', href: '#/' }, backText),
        d.top,
        el('div', { class: 'board-wrap' }, d.evalbar,
          el('div', { class: 'board-frame' }, el('div', { class: 'board' }, d.cg), d.badges)),
        d.bottom,
        controls,
        d.legend),
      el('section', { class: 'side-col card' },
        el('div', { class: 'side-head' },
          el('div', { class: 'side-top' },
            el('a', { class: 'back', href: '#/' }, backText),
            S.isDemo
              ? el('span', { class: 'side-top-right' }, demoCopyBtn, el('span', { class: 'tag demo' }, `Demo ${S.demoIdx + 1} of ${S.demos.length}`))
              : S.meta.url ? el('a', { class: 'back', href: S.meta.url, target: '_blank', rel: 'noopener' }, extLabel) : null),
          el('div', { class: 'side-title' },
            S.isDemo
              ? el('b', {}, S.demo.title)
              : el('b', {}, `${S.user} vs ${S.meta.opponent}`),
            el('span', { class: 'muted small' }, opening)),
          d.summary,
          d.graph),
        tabBar,
        d.panesBox)),
  );

  S.cg = Chessground(d.cg, {
    orientation: S.orientation,
    coordinates: true,
    animation: { enabled: true, duration: 180 },
    highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: true, events: { after: onBoardMove } },
    premovable: { enabled: false },
    drawable: { enabled: true, visible: true, brushes: BOARD_BRUSHES },
  });
  const onResize = () => {
    const was = isCompact();
    fitBoard();
    if (was !== isCompact()) { S.sel = null; update(); }
  };
  const onKey = e => {
    if (e.target.matches('input, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'arrowleft') step(-1);
    else if (k === 'arrowright') step(1);
    else if (k === 'home') go(0);
    else if (k === 'end') go(S.plies.length);
    else if (k === 'f') flip();
    else if (k === 'n') jumpMoment(1);
    else if (k === 'p') jumpMoment(-1);
    else if (['1', '2', '3'].includes(k)) selectGroup(Number(k) - 1);
    else if (k === 'escape' && S.variation) go(S.variation.base);
    else return;
    e.preventDefault();
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('keydown', onKey);
  const prev = cleanup;
  cleanup = () => { prev(); window.removeEventListener('resize', onResize); window.removeEventListener('keydown', onKey); };
  updateSoundButton();
  updateTabs();
  buildMoveList();
  fitBoard();
}

// Chessground rounds the board down to a multiple of 8 device pixels, which left a
// strip of empty frame on the right and bottom. Size the frame to that same
// multiple so the squares fill it exactly, whatever the display scaling.
function fitBoard() {
  const review = $('.review');
  if (!review) return;
  const w = innerWidth, h = innerHeight;
  // Phones: the review is one screen. Portrait stacks the board over the panel; a short
  // landscape window (a phone on its side, whatever its width) puts them side by side.
  const land = w > h && h <= 520;
  const portrait = !land && w <= 760;
  review.classList.toggle('compact', portrait || land);
  review.classList.toggle('land', land);
  document.body.classList.toggle('compact-review', portrait || land);
  let target;
  if (portrait) {
    // As wide as the screen, unless that leaves the panel less than a quarter of it (155px
    // at least): the panel scrolls, but the start of the explanation should be in view.
    const fixed = $('.player.top').offsetHeight + $('.controls').offsetHeight + 5 + parseFloat(getComputedStyle(review).paddingTop);
    target = Math.min(w, h - fixed - Math.max(155, h * 0.25));
  } else if (land) {
    target = Math.min(h - parseFloat(getComputedStyle(review).paddingTop) - 4, w - 300);
  } else {
    const side = Math.min(460, Math.max(360, w * 0.32));
    target = w <= 1020 ? w - 70 : Math.min(h - 225, w - side - 120, 820);
  }
  const dpr = devicePixelRatio || 1;
  // Chessground rounds the board down to a multiple of 8 device pixels, which left a
  // strip of empty frame on the right and bottom. Size the frame to that same multiple.
  const size = Math.floor((Math.max(portrait || land ? 200 : 300, target) * dpr) / 8) * 8 / dpr;
  review.style.setProperty('--board', `${size}px`);
  S.cg?.redrawAll();
}

function toggleSound() {
  store.set('sound', !store.get('sound', true));
  updateSoundButton();
}

function updateSoundButton() {
  S.dom.sound.textContent = store.get('sound', true) ? '🔈' : '🔇';
}

// ---------------------------------------------------------------- navigation

function stopAutoplay() {
  clearInterval(S.autoplay);
  S.autoplay = null;
}

function go(i, { silent = false } = {}) {
  stopAutoplay();
  const target = Math.max(0, Math.min(S.plies.length, i));
  if (!silent && !S.variation && Math.abs(target - S.cur) === 1) {
    tock(S.plies[Math.min(target, S.cur)]?.san);
  }
  S.variation = null;
  S.hint = null;
  S.sel = null; S.sub = 0;
  S.cur = target;
  update();
}

function step(delta) {
  stopAutoplay();
  const v = S.variation;
  if (v) {
    const idx = v.idx + delta;
    if (idx < 0) return go(v.base);
    if (idx > v.moves.length) return;
    v.idx = idx;
    if (delta > 0) tock(v.moves[idx - 1]?.san);
    S.hint = null;
    return update();
  }
  go(S.cur + delta);
}

function jumpMoment(dir) {
  if (S.isDemo) {
    const next = S.demoIdx + dir;
    if (next < 0 || next >= S.demos.length) return;
    location.hash = `#/demo/${S.demos[next].id}`;
    return;
  }
  const list = moments().map(p => p.ply);
  if (!list.length) return;
  const here = S.variation ? S.variation.base : S.cur;
  const target = dir > 0 ? list.find(p => p > here) : [...list].reverse().find(p => p < here);
  if (target === undefined) return;
  setTab('coach');
  go(target, { silent: true });
}

// Distinct candidate moves of a position: when "simple" or "tricky" is also the
// best move, the roles share one entry instead of repeating it.

function flip() {
  S.orientation = S.orientation === 'white' ? 'black' : 'white';
  S.cg.set({ orientation: S.orientation });
  update();
}

function onBoardMove(orig, dest) {
  stopAutoplay();
  const chess = new Chess(currentFen());
  let mv;
  try { mv = chess.move({ from: orig, to: dest, promotion: 'q' }); } catch { return update(); }
  const uci = mv.from + mv.to + (mv.promotion || '');
  tock(mv.san);
  // Playing the game's own next move just walks the main line.
  if (!S.variation && S.plies[S.cur]?.uci === uci) return go(S.cur + 1, { silent: true });
  if (!S.variation) S.variation = { base: S.cur, moves: [], idx: 0, label: 'Your variation' };
  const v = S.variation;
  v.moves = v.moves.slice(0, v.idx);
  v.moves.push({ uci, san: mv.san, fen: chess.fen() });
  v.idx = v.moves.length;
  S.hint = null;
  S.sel = null; S.sub = 0;
  update();
}

function playLine(ucis, label, fromFen = null) {
  stopAutoplay();
  // Lines start from the position on the board, or (for "what happens after
  // your move") from the main-line position before it.
  const base = S.variation ? S.variation.base : S.cur;
  const startFen = fromFen || currentFen();
  const prefix = S.variation && !fromFen ? S.variation.moves.slice(0, S.variation.idx) : [];
  const chess = new Chess(startFen);
  const moves = [];
  for (const u of ucis) {
    try {
      const mv = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      moves.push({ uci: u, san: mv.san, fen: chess.fen() });
    } catch { break; }
  }
  if (!moves.length) return;
  S.variation = { base, moves: prefix.concat(moves), idx: prefix.length, label };
  S.autoplay = setInterval(() => {
    const v = S.variation;
    if (!v || v.idx >= v.moves.length) return stopAutoplay();
    v.idx += 1;
    tock(v.moves[v.idx - 1].san);
    update();
  }, 850);
  update();
}

// ---------------------------------------------------------------- rendering

function update() {
  // A job that finishes after the user left the game must not draw on a board that is gone.
  if (!S.cg || !S.alive) return;
  const fen = currentFen();
  const turn = turnOf(fen);
  const chess = new Chess(fen);
  S.cg.set({
    fen,
    turnColor: turn,
    lastMove: lastMove(),
    check: chess.inCheck() ? turn : false,
    movable: { color: turn, dests: dests(fen) },
  });
  drawShapes();
  updateMoveBadge();
  updatePlayers();
  updateEvalbar();
  updateMoveList();
  updateGraph();
  updateSummary();
  updateCoach();
}

function drawShapes() {
  const advice = currentAdvice();
  let shapes = [];
  let used = new Set();
  if (advice) {
    const groups = adviceGroups(advice);
    const sel = S.sel ?? defaultSel(groups, advice);
    const playedUci = !S.isDemo && advice.critical ? advice.facts.played?.uci : null;
    ({ shapes, used } = boardShapes(groups, sel, playedUci, S.hint));
  } else if (S.hint) {
    shapes = [{ orig: S.hint.slice(0, 2), dest: S.hint.slice(2, 4), brush: 'hint' }];
    used.add('best');
  }
  S.cg.setAutoShapes(shapes);
  S.dom.legend.replaceChildren(...legendItems(used));
}

// The class of the move that led to the position, on its destination square, as on
// chess.com. Variations carry no classes, so they show none.
function updateMoveBadge() {
  const i = S.variation ? 0 : S.cur;
  if (S.isDemo && i === S.demo.ply) {
    S.dom.badges.replaceChildren();
    return;
  }
  const p = S.review && i > 0 ? S.plies[i - 1] : null;
  if (!p || !JUDGEMENTS[p.judgement]) {
    S.dom.badges.replaceChildren();
    return;
  }
  const file = p.uci.charCodeAt(2) - 97;
  const rank = Number(p.uci[3]) - 1;
  const white = S.orientation === 'white';
  const col = white ? file : 7 - file;
  const row = white ? 7 - rank : rank;
  const badge = jIcon(p.judgement, 'on-board');
  // Top-right corner of the square, sticking out a little as on chess.com.
  badge.style.left = `${(col + 0.66) * 12.5}%`;
  badge.style.top = `${(row - 0.1) * 12.5}%`;
  S.dom.badges.replaceChildren(badge);
}

function updatePlayers() {
  const g = S.meta;
  const userColor = g.user_color;
  const oppColor = userColor === 'white' ? 'black' : 'white';
  const row = (color, name, rating, you) => [
    el('span', { class: `piece-dot ${color}` }), el('b', {}, name), el('span', { class: 'muted' }, `(${rating})`),
    you ? el('span', { class: 'tag' }, 'you') : null,
  ].filter(Boolean);
  const user = row(userColor, S.user, g.user_rating, true);
  const opp = row(oppColor, g.opponent, g.opponent_rating, false);
  const userBottom = S.orientation === userColor;
  S.dom.bottom.replaceChildren(...(userBottom ? user : opp));
  S.dom.top.replaceChildren(...(userBottom ? opp : user));
}

function updateEvalbar() {
  const bar = S.dom.evalbar;
  bar.classList.toggle('flipped', S.orientation === 'black');
  bar.classList.toggle('stale', !!S.variation || !S.review);
  const i = S.variation ? S.variation.base : S.cur;
  const p = S.review && i > 0 ? S.plies[i - 1] : null;
  const win = p ? p.white_win : 50;
  // A height in the vertical bar, a width in the phone's horizontal strip.
  S.dom.evalFill.style.setProperty('--win', `${win}%`);
  S.dom.evalLabel.textContent = p ? p.white_eval.replace('+', '') : '';
  S.dom.evalLabel.classList.toggle('on-white', win >= 50);
}

function buildMoveList() {
  if (!S.dom) return;
  const rows = [];
  S.moveEls = [];
  for (let i = 0; i < S.plies.length; i += 2) {
    const w = S.plies[i];
    const b = S.plies[i + 1];
    rows.push(el('div', { class: 'move-row' },
      el('span', { class: 'move-no' }, `${w.move_number}.`),
      moveCell(w), b ? moveCell(b) : el('span')));
  }
  S.dom.moves.replaceChildren(...rows);
}

function moveCell(p) {
  const j = p.judgement && JUDGEMENTS[p.judgement];
  const kind = kindOf(p);
  const cell = el('button', {
    class: `move j-${p.judgement || 'none'}${kind ? ` critical k-${kind}` : ''}`,
    title: j ? j.label : null,
    onclick: () => go(p.ply + 1, { silent: true }),
  },
  j ? jIcon(p.judgement, 'sm') : null,
  el('span', { class: 'san' }, p.san),
  kind ? el('span', { class: 'crit', title: KINDS[kind].label }, KINDS[kind].icon) : null);
  S.moveEls[p.ply] = cell;
  return cell;
}

function updateMoveList() {
  const active = S.variation ? S.variation.base - 1 : S.cur - 1;
  S.moveEls?.forEach((cell, i) => cell.classList.toggle('active', i === active));
  const cell = S.moveEls?.[active];
  if (cell && S.tab === 'moves') {
    const box = S.dom.panesBox;
    const top = cell.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    if (top < box.scrollTop + 40 || top > box.scrollTop + box.clientHeight - 40) box.scrollTop = top - box.clientHeight / 2;
  }
}

function buildGraph() {
  const n = S.plies.length;
  if (!S.review || !n || S.isDemo) return;
  const W = 600, H = 80;
  const y = p => H - (p.white_win / 100) * H;
  const pts = [[0, H / 2], ...S.plies.map((p, i) => [((i + 1) / n) * W, y(p)])];
  const area = `M0,${H} ` + pts.map(([px, py]) => `L${px.toFixed(1)},${py.toFixed(1)}`).join(' ') + ` L${W},${H} Z`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Evaluation over the game: click to jump to a move');
  // Key moments are drawn at the position before the user's move (x = ply).
  svg.innerHTML = `<rect class="g-black" width="${W}" height="${H}"/><path class="g-white" d="${area}"/>`
    + `<line class="g-mid" x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}"/>`
    + moments().map(p => {
      const prev = p.ply > 0 ? S.plies[p.ply - 1] : { white_win: 50 };
      return `<circle class="g-crit k-${kindOf(p)}" cx="${(p.ply / n) * W}" cy="${y(prev)}" r="4.5"/>`;
    }).join('')
    + `<line class="g-cursor" x1="0" y1="0" x2="0" y2="${H}"/>`;
  svg.addEventListener('click', e => {
    const r = svg.getBoundingClientRect();
    go(Math.round(((e.clientX - r.left) / r.width) * n), { silent: true });
  });
  S.dom.graph.replaceChildren(svg);
}

function updateGraph() {
  const line = S.dom.graph.querySelector('.g-cursor');
  if (!line) return;
  const i = S.variation ? S.variation.base : S.cur;
  const x = (i / S.plies.length) * 600;
  line.setAttribute('x1', x);
  line.setAttribute('x2', x);
}

function updateSummary() {
  const r = S.review;
  if (!r || S.isDemo) { S.dom.summary.replaceChildren(); return; }
  if (S.dom.summary.childElementCount) return;
  const userColor = r.game.user_color;
  const oppColor = userColor === 'white' ? 'black' : 'white';
  const acc = c => (r.accuracy[c] == null ? '–' : r.accuracy[c].toFixed(1));
  S.dom.summary.replaceChildren(
    el('div', { class: 'accuracy', title: 'Accuracy (Lichess formula)' },
      el('span', { class: 'acc' }, el('span', { class: 'acc-num' }, acc(userColor)), el('span', { class: 'muted small' }, 'you')),
      el('span', { class: 'acc' }, el('span', { class: 'acc-num soft' }, acc(oppColor)), el('span', { class: 'muted small' }, S.meta.opponent))));
}

// How many moves of each class both players made; the simple and tricky rows only
// show up when the user played such a move.
function qualityTable() {
  const r = S.review;
  const userColor = r.game.user_color;
  const counts = mine => {
    const c = {};
    for (const p of r.plies) if ((p.color === userColor) === mine) c[p.judgement] = (c[p.judgement] || 0) + 1;
    return c;
  };
  const cu = counts(true), co = counts(false);
  const keys = Object.keys(JUDGEMENTS).filter(k => !['simple', 'tricky'].includes(k) || cu[k]);
  return el('div', { class: 'quality' },
    el('div', { class: 'q-row head muted' }, el('span', {}, 'Move quality'), el('span', { class: 'n' }, 'you'), el('span', { class: 'n' }, 'opp.')),
    ...keys.map(k => el('div', { class: 'q-row' },
      el('span', { class: 'q-label' }, jIcon(k, 'sm'), JUDGEMENTS[k].label),
      el('span', { class: 'n' }, cu[k] || 0),
      el('span', { class: 'n soft' }, co[k] || 0))));
}

// ---------------------------------------------------------------- coach

function updateCoach() {
  const c = S.dom.coach;
  if (!S.review) {
    c.replaceChildren(...reviewProgress().filter(Boolean));
    return;
  }
  const parts = [];
  if (S.variation) parts.push(variationBanner());
  const advice = currentAdvice();
  if (advice?.critical) parts.push(...criticalView(advice));
  else if (advice) parts.push(...optionsView(advice));
  else if (!S.variation && S.cur === 0) parts.push(...introView());
  else {
    parts.push(...moveInfo());
    parts.push(analyseButton());
  }
  c.replaceChildren(...parts.filter(Boolean));
  // A new position starts at the top of the panel; choosing another card or stepping
  // through a line keeps the reader where they are.
  const at = S.variation ? `v${S.variation.base}` : S.cur;
  if (at !== S.coachAt && S.tab === 'coach') S.dom.panesBox.scrollTop = 0;
  S.coachAt = at;
}

function coachHead(title, sub, cls = '') {
  return el('div', { class: `coach-head ${cls}` },
    el('span', { class: 'coach-avatar', 'aria-hidden': 'true' }, '♞'),
    el('div', {}, el('h3', {}, title), sub ? el('span', { class: 'muted small' }, sub) : null));
}

function progressBar(fraction, message) {
  return el('div', { class: 'progress' },
    el('div', { class: 'progress-track' }, el('div', { class: 'progress-fill', style: `width:${Math.max(3, Math.round(fraction * 100))}%` })),
    el('span', { class: 'muted small' }, spinner(), ' ', message));
}

function reviewProgress() {
  const job = S.job;
  if (job?.status === 'error') {
    const netErr = failKind(job.error || '') === 'net';
    return [
      coachHead('Something went wrong'),
      el('p', { class: 'error' }, job.error || 'Error'),
      netErr ? el('p', { class: 'muted small' }, 'On mobile or an unstable connection, Retry resumes where the download stopped. If you opened this inside an app (like LinkedIn), opening the link in Safari or Chrome also helps.') : null,
      el('button', { class: 'btn', onclick: route }, 'Retry'),
    ];
  }
  const msg = job?.message || 'Queued';
  const f = job?.fraction || 0;
  const stage = msg.startsWith('Writing') ? 2 : msg.startsWith('Analysing') ? 1 : msg.startsWith('Evaluating') ? 0 : -1;
  const steps = ['Evaluating every move', 'Analysing the key moments', 'Writing the explanations'];
  let eta = 'This takes a few minutes';
  if (f > 0.05 && job?.elapsed) {
    const left = (job.elapsed / f) * (1 - f);
    eta = left > 90 ? `About ${Math.round(left / 60)} minutes to go` : left > 30 ? 'A minute or so to go' : 'Almost done';
  }
  const cancelBtn = el('button', {
    class: 'btn small', type: 'button',
    onclick: async () => {
      if (BROWSER && job?.id) await api(`/api/jobs/${job.id}`, { method: 'DELETE' }).catch(() => {});
      location.hash = '#/';
    },
  }, 'Cancel');
  return [
    coachHead('Studying your game', eta),
    el('ol', { class: 'steps' }, ...steps.map((s, i) =>
      el('li', { class: i < stage ? 'done' : i === stage ? 'now' : '' }, el('span', { class: 'step-dot' }, i < stage ? '✓' : i + 1), s))),
    progressBar(f, msg),
    BROWSER && stage < 0 ? el('p', { class: 'muted small' }, 'First visit caches ~26 MB of engine files once (resumable on flaky connections).') : null,
    el('div', { class: 'progress-actions' },
      el('p', { class: 'muted small' }, 'Meanwhile you can step through the moves on the board.'),
      cancelBtn),
  ];
}

function variationBanner() {
  const v = S.variation;
  const sans = v.moves.map((m, i) => el('button', {
    class: 'var-move' + (i === v.idx - 1 ? ' active' : ''),
    onclick: () => { stopAutoplay(); v.idx = i + 1; update(); },
  }, m.san));
  return el('div', { class: 'variation' },
    el('div', { class: 'var-head' }, el('b', {}, v.label || 'Variation'),
      el('button', { class: 'btn small', onclick: () => go(v.base, { silent: true }) }, '↩ Back to the game')),
    el('div', { class: 'var-moves' }, ...sans));
}

function introView() {
  if (S.isDemo) {
    return [
      coachHead(S.demo.short_title, `${S.demo.opening} · ${S.demo.elo_label}`),
      el('p', {}, ...richText(S.demo.takeaway)),
      el('button', { class: 'btn primary', onclick: () => go(S.demo.ply, { silent: true }) }, 'Jump to the featured position ▶'),
    ];
  }
  const list = moments();
  const nm = list.filter(p => kindOf(p) === 'mistake').length;
  const nc = list.filter(p => kindOf(p) === 'choice').length;
  const parts = [];
  if (nm) parts.push(`${nm} ${nm === 1 ? 'mistake to review' : 'mistakes to review'}`);
  if (nc) parts.push(`${nc} ${nc === 1 ? 'practical choice' : 'practical choices'}`);
  return [
    coachHead('Ready to review?', 'Use ← → or N for the next key moment'),
    el('p', {}, list.length ? `I found ${parts.join(' and ')}.` : 'No critical moments: a clean game!'),
    list.length ? el('div', { class: 'moment-list' }, ...list.map(p => {
      const k = kindOf(p);
      const c = criticalAt(p.ply);
      const note = k === 'mistake' ? `best was ${c?.facts.best.san || p.best_san}` : alternativesNote(c);
      return el('button', { class: `moment-row k-${k}`, onclick: () => go(p.ply, { silent: true }) },
        el('span', { class: 'moment-icon', title: KINDS[k].label }, KINDS[k].icon),
        el('span', { class: 'moment-move' }, jIcon(p.judgement, 'sm'), el('span', { class: 'mv' }, moveLabel(p))),
        el('span', { class: 'muted small' }, note));
    })) : null,
    list.length ? el('button', { class: 'btn primary', onclick: () => jumpMoment(1) }, 'Start with the first moment ▶') : null,
    qualityTable(),
  ];
}

function alternativesNote(c) {
  if (!c) return '';
  const f = c.facts;
  const role = f.played?.roles?.[0];
  if (role && role !== 'best') return `you found the ${ROLES[role].label.toLowerCase()} move`;
  const notes = [];
  if (!f.same?.simple_is_best) notes.push(`simplest ${f.simple.san}`);
  if (!f.same?.tricky_is_best) notes.push(`trickiest ${f.tricky.san}`);
  return notes.join(' · ');
}

function moveInfo() {
  if (S.variation) return [coachHead('Explore', 'Move the pieces to try other ideas')];
  const i = S.cur;
  const p = S.plies[i - 1];
  const mine = p.color === S.meta.user_color;
  const out = [verdict(p, mine ? 'your move' : `${S.meta.opponent}'s move`, forUser(p.white_eval))];
  if (S.isDemo) {
    out.push(el('button', { class: 'btn soft', onclick: () => { setTab('coach'); go(S.demo.ply, { silent: true }); } }, '↩ Back to the featured position'));
    return out;
  }
  if (p.uci !== p.best_uci && ['inaccuracy', 'mistake', 'blunder'].includes(p.judgement)) {
    out.push(el('p', {}, 'Better was ', el('span', { class: 'mv' }, p.best_san), '. ',
      el('button', { class: 'link', onclick: () => { go(i - 1, { silent: true }); S.hint = p.best_uci; drawShapes(); } }, 'Show me')));
  }
  if (p.critical) {
    const k = kindOf(p);
    out.push(el('button', { class: `btn soft k-${k}`, onclick: () => { setTab('coach'); go(i - 1, { silent: true }); } }, `${KINDS[k].icon} Review this moment`));
  }
  return out;
}

function analyseButton() {
  const key = currentHistory().join(' ');
  const pj = S.posJob?.key === key ? S.posJob.job : null;
  if (pj && !['done', 'error', 'cancelled'].includes(pj.status)) {
    return progressBar(pj.fraction || 0, pj.message || 'Queued');
  }
  const fen = currentFen();
  if (new Chess(fen).isGameOver()) return el('p', { class: 'muted small' }, 'Game over.');
  const side = turnOf(fen) === S.meta.user_color ? 'you' : S.meta.opponent;
  return el('div', { class: 'analyse' },
    pj?.status === 'error' ? el('p', { class: 'error small' }, pj.error) : null,
    el('button', { class: 'btn soft', onclick: runPositionJob }, `Analyse this position`),
    el('span', { class: 'muted small' }, `to move: ${side} · about 15 seconds`));
}

// The headline of a move: its class badge, "14.h4 is the trickiest move", the eval.
function verdict(p, sub, evalText) {
  const j = JUDGEMENTS[p.judgement] || { phrase: '' };
  return el('div', { class: `verdict j-${p.judgement}` },
    jIcon(p.judgement, 'lg'),
    el('div', { class: 'verdict-text' },
      el('h3', {}, el('span', { class: 'mv' }, moveLabel(p)), ` ${j.phrase}`),
      sub ? el('span', { class: 'muted small' }, sub) : null),
    evalText ? el('span', { class: 'verdict-eval', title: 'Evaluation after the move, from your point of view' }, evalText) : null);
}

// An eval written from White's side ("+0.85", "#-3"), seen from the user's side.
function forUser(whiteEval) {
  if (S.meta.user_color === 'white' || !whiteEval) return whiteEval;
  if (whiteEval.startsWith('#')) return whiteEval.startsWith('#-') ? `#${whiteEval.slice(2)}` : `#-${whiteEval.slice(1)}`;
  const n = -parseFloat(whiteEval);
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
}

function playedLineAction(f) {
  const line = f.played?.line?.uci;
  if (!line?.length) return null;
  const fen = currentFen();
  return () => playLine(line, `After your ${f.played.move}`, fen);
}

function criticalView(advice) {
  const f = advice.facts;
  const n = advice.narration || {};
  const kind = advice.kind || 'mistake';
  const navBtn = (label, title, dir, off) => el('button', {
    class: 'icon-btn tiny', title, 'aria-label': title, disabled: off, onclick: () => jumpMoment(dir),
  }, label);
  if (S.isDemo) {
    const out = [
      el('div', { class: 'moment-bar k-choice' },
        el('span', { class: 'moment-kind' }, `◆ ${S.demo.tag}`),
        el('span', { class: 'moment-nav' },
          navBtn('◀', 'Previous example (P)', -1, S.demoIdx <= 0),
          el('span', { class: 'muted small' }, `${S.demoIdx + 1} of ${S.demos.length}`),
          navBtn('▶', 'Next example (N)', 1, S.demoIdx >= S.demos.length - 1))),
    ];
    if (!isCompact()) out.push(el('p', { class: 'summary-text' }, ...richText(S.demo.takeaway)));
    out.push(...optionsSection(advice));
    out.push(el('div', { class: 'footnote muted tiny' },
      el('span', { class: 'src' }, 'Analysed with Stockfish + Maia-3 · drag pieces to explore'),
      el('a', { class: 'link tiny', href: '#/' }, ' · review your own game')));
    return out;
  }
  const p = S.plies[S.cur];
  const list = moments();
  const idx = list.findIndex(m => m.ply === S.cur);
  const out = [
    el('div', { class: `moment-bar k-${kind}` },
      el('span', { class: 'moment-kind' }, `${KINDS[kind].icon} ${KINDS[kind].label}`),
      el('span', { class: 'moment-nav' },
        navBtn('◀', 'Previous key moment (P)', -1, idx <= 0),
        el('span', { class: 'muted small' }, `${idx + 1} of ${list.length}`),
        navBtn('▶', 'Next key moment (N)', 1, idx >= list.length - 1))),
  ];
  // On a phone the "your move" card carries the verdict, so the explanation starts higher.
  if (!isCompact()) out.push(verdict(p, 'your move', f.played.eval));
  const afterYours = kind === 'mistake' ? playedLineAction(f) : null;
  if (!isCompact()) {
    if (n.summary) out.push(el('p', { class: 'summary-text' }, ...richText(n.summary)));
    if (afterYours) out.push(el('button', { class: 'link warn', onclick: afterYours }, '↯ See what happens after your move'));
  }
  if (!isCompact() && f.same?.only_one_candidate) {
    out.push(el('p', { class: 'muted small' }, 'There was only one good move here: no alternatives within the margin.'));
  }
  out.push(...optionsSection(advice));
  out.push(narrationFooter(n, undefined, BROWSER ? challengeButton(f) : null));
  return out;
}

function optionsView(advice) {
  const f = advice.facts;
  const n = advice.narration || {};
  const out = [coachHead('Your options', `${SIDES[f.side] || f.side} to move · Elo ${f.user_elo} vs ${f.opponent_elo}`)];
  if (n.summary) out.push(el('p', { class: 'summary-text' }, ...richText(n.summary)));
  if (f.same?.only_one_candidate) out.push(el('p', { class: 'muted small' }, 'There is only one good move here.'));
  out.push(...optionsSection(advice));
  out.push(narrationFooter(n, false));
  return out;
}

function narrationFooter(n, canRegenerate = !BROWSER || !!LLM_URL, extra = null) {
  const nj = S.narrJob;
  const source = n.source === 'template' ? (BROWSER ? 'Explanations written from the Stockfish and Maia data' : 'Automatic explanations (LLM unavailable)')
    : n.source ? `Explanations by ${n.source}, based on Stockfish and Maia data` : '';
  return el('div', { class: 'footnote muted tiny' },
    el('span', { class: 'src' }, source),
    canRegenerate && nj && nj.status !== 'error'
      ? el('span', {}, ' · ', spinner(), ` ${nj.message || 'rewriting…'}`)
      : canRegenerate ? el('button', {
        class: 'link tiny', onclick: runNarrationJob,
        title: BROWSER ? 'Sends the facts of each key moment (positions, moves, evaluations; no names) to an AI service' : null,
      }, BROWSER ? ' · rewrite with AI' : ' · rewrite the explanations') : null,
    extra,
    nj?.status === 'error' ? el('span', { class: 'error' }, ` ${nj.error}`) : null);
}

function setTab(key) {
  S.tab = key;
  store.set('tab', key);
  updateTabs();
  if (key === 'moves') updateMoveList();
}

function updateTabs() {
  for (const k of ['coach', 'moves']) {
    S.dom.tabs[k].classList.toggle('on', S.tab === k);
    S.dom.tabs[k].setAttribute('aria-selected', String(S.tab === k));
    S.dom.panes[k].hidden = S.tab !== k;
  }
}

function roleGroups(f) {
  const groups = [];
  for (const role of ['best', 'simple', 'tricky']) {
    const c = f[role];
    if (!c) continue;
    const g = groups.find(x => x.c.uci === c.uci);
    if (g) g.roles.push(role);
    else groups.push({ c, roles: [role] });
  }
  return groups;
}

function adviceGroups(advice) {
  const f = advice.facts;
  return roleGroups(f.same?.only_one_candidate ? { best: f.best } : f);
}

// For a practical choice open on the alternative (that is the point of the
// moment); for a mistake open on the best move.

function defaultGroup(groups, kind, played) {
  // If you played the simplest or trickiest move, open on it; otherwise, for a
  // practical choice, on the alternative to the best move.
  const mine = played ? groups.findIndex(g => g.c.uci === played.uci && g.roles.some(r => r !== 'best')) : -1;
  if (mine >= 0) return mine;
  if (kind === 'choice' && groups.length > 1) return 1;
  return 0;
}

// Phones show the coach as cards: "your move" and the options are buttons, and only the
// chosen one explains itself, so the whole review fits one screen.
const isCompact = () => !!document.querySelector('.review.compact');

// For a mistake the compact view opens on "your move" (-1): what went wrong comes first.
function defaultSel(groups, advice) {
  if (S.isDemo && S.demo?.default_role) {
    const i = groups.findIndex(g => g.roles.includes(S.demo.default_role));
    if (i >= 0) return i;
  }
  if (isCompact() && !S.isDemo && advice.critical && advice.kind === 'mistake') return -1;
  return defaultGroup(groups, advice.kind, !S.isDemo && advice.critical ? advice.facts.played : null);
}

function selectGroup(i) {
  const advice = currentAdvice();
  if (!advice) return;
  const count = adviceGroups(advice).length;
  if (i >= count || i < (isCompact() && !S.isDemo && advice.critical ? -1 : 0)) return;
  S.sel = i;
  S.sub = 0;
  drawShapes();
  updateCoach();
}

// The distinct candidate moves as an accordion: one row each (badges, roles, move,
// eval) and only the selected one open with its explanation and numbers.
function optionsSection(advice) {
  const groups = adviceGroups(advice);
  const n = advice.narration || {};
  const played = !S.isDemo && advice.critical ? advice.facts.played : null;
  if (S.sel == null || S.sel >= groups.length || (S.sel < 0 && !(isCompact() && !S.isDemo && advice.critical))) S.sel = defaultSel(groups, advice);
  if (isCompact()) {
    const rows = groups.map((g, i) => optionRow(g, i, n, played?.uci));
    if (!S.isDemo && advice.critical) rows.unshift(youRow(advice));
    return [el('div', { class: 'options', style: `--n:${rows.length}` }, ...rows)];
  }
  return [
    el('div', { class: 'options-label' }, el('span', {}, groups.length > 1 ? 'Your options' : 'The move'),
      el('span', { class: 'muted' }, 'eval for you')),
    el('div', { class: 'options', style: `--n:${groups.length}` }, ...groups.map((g, i) => optionRow(g, i, n, played?.uci))),
  ];
}

// "Your move" as the first card of the compact view: what you played and what it meant.
function youRow(advice) {
  const f = advice.facts;
  const n = advice.narration || {};
  const open = S.sel === -1;
  const after = advice.kind === 'mistake' ? playedLineAction(f) : null;
  const p = S.plies[S.cur];
  const head = el('button', { class: 'opt-head', 'aria-expanded': String(open), onclick: () => selectGroup(-1),
    title: `${moveLabel(p)} ${JUDGEMENTS[p.judgement]?.phrase ?? ''}` },
  el('span', { class: 'opt-icons' }), el('span', { class: 'opt-roles' }, 'Your move'),
  el('span', { class: 'opt-move' }, jIcon(p.judgement, 'sm'), el('b', { class: 'mv' }, f.played.san)), el('span', { class: 'opt-eval' }, f.played.eval));
  if (!open) return el('div', { class: 'opt you' }, head);
  return el('div', { class: 'opt you open' }, head,
    el('div', { class: 'opt-body' },
      n.summary ? el('p', {}, ...richText(n.summary)) : null,
      f.same?.only_one_candidate ? el('p', { class: 'muted' }, 'There was only one good move here: no alternatives within the margin.') : null,
      after ? el('button', { class: 'link warn', onclick: after }, '↯ See what happens after your move') : null));
}

function optionRow({ c, roles }, i, n, playedUci) {
  const open = i === S.sel;
  const [primary, ...others] = roles;
  const head = el('button', { class: 'opt-head', 'aria-expanded': String(open), title: `Key ${i + 1}`, onclick: () => selectGroup(i) },
    el('span', { class: 'opt-icons' }, ...roles.map(r => jIcon(r))),
    el('span', { class: 'opt-roles' }, roles.map(r => ROLES[r].label).join(' · ')),
    el('span', { class: 'opt-move' }, el('b', { class: 'mv' }, c.san), c.uci === playedUci ? el('span', { class: 'tag mine' }, 'yours') : null),
    el('span', { class: 'opt-eval' }, c.eval));
  if (!open) return el('div', { class: `opt ${primary}` }, head);
  const traps = roles.includes('tricky') ? c.traps : null;
  // On a phone a card that stands for several roles (the same move) has a small switch
  // between their explanations, instead of stacking them.
  const compact = isCompact();
  const sub = compact && roles.length > 1 ? Math.min(S.sub ?? 0, roles.length - 1) : 0;
  const texts = compact
    ? [n[roles[sub]] ? el('p', {}, ...richText(n[roles[sub]])) : null]
    : [n[primary] ? el('p', {}, ...richText(n[primary])) : null,
      ...others.map(r => (n[r] ? el('p', { class: 'secondary' }, ...richText(n[r])) : null))];
  const switcher = compact && roles.length > 1
    ? el('div', { class: 'role-pills' }, ...roles.map((r, k) => el('button', {
      class: 'pill-btn' + (k === sub ? ' on' : ''), type: 'button', onclick: () => { S.sub = k; updateCoach(); },
    }, ROLES[r].label)))
    : null;
  return el('div', { class: `opt ${primary} open` }, head,
    el('div', { class: 'opt-body' },
      switcher,
      ...texts,
      factsGrid([
        ['Vs best defense', c.at_your_level, 'Expected score if you play at your Elo against Stockfish’s best replies.'],
        ['Vs real human', c.vs_human, 'Expected score when both players play like humans of their Elo.'],
        ['Human pick', pct(c.naturalness), 'How often players at your Elo choose this move according to Maia-3.'],
        c.opponent_error_prob > 0
          ? ['Opp. blunders', pct(c.opponent_error_prob), 'Estimated chance your opponent answers with a costly mistake.']
          : null,
      ]),
      el('div', { class: 'opt-actions' },
        el('button', { class: 'link', onclick: () => playLine(c.line.uci, `${ROLES[primary].label}: ${c.move}`) }, '▶ Show the line'),
        traps?.[0]?.punishment_uci
          ? el('button', { class: 'link', onclick: () => playLine([c.uci, traps[0].reply_uci, traps[0].punishment_uci], `Trap: ${c.move}`) }, '⚑ Show the trap')
          : null)));
}

function factsGrid(entries) {
  const items = entries.filter(Boolean);
  const tip = el('p', { class: 'fact-tip muted small', hidden: true });
  let activeBtn = null;
  const buttons = items.map(([label, value, desc]) => {
    const btn = el('button', {
      class: 'fact', type: 'button', title: desc, 'aria-expanded': 'false',
      onclick: () => {
        const same = activeBtn === btn;
        if (activeBtn) {
          activeBtn.classList.remove('on');
          activeBtn.setAttribute('aria-expanded', 'false');
        }
        if (same) {
          activeBtn = null;
          tip.hidden = true;
        } else {
          activeBtn = btn;
          btn.classList.add('on');
          btn.setAttribute('aria-expanded', 'true');
          tip.replaceChildren(el('b', {}, `${label}: `), desc);
          tip.hidden = false;
          tip.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      },
    }, el('span', { class: 'muted' }, label), el('b', {}, value));
    return btn;
  });
  return el('div', { class: 'facts-wrap' }, el('div', { class: 'facts' }, ...buttons), tip);
}
