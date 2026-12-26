// End-to-end check in a real browser: serves the exported site, opens it, reviews a pasted
// game with the workers and WebAssembly, and reports what the page printed.
// Usage: node web-tests/e2e.mjs [GAME_ID] [CHROMIUM_PATH]   (pnpm run build && smartchess export first)
//        QUICK=1 node web-tests/e2e.mjs - /usr/bin/google-chrome   (only the pages that need no engines)

import { createServer } from 'node:http';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';

const SITE = new URL('../site/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const gameId = process.argv[2] ?? '174318730366';
const chrome = process.argv[3] ?? 'C:/Program Files/Chromium/Application/chrome.exe';
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.onnx': 'application/octet-stream', '.svg': 'image/svg+xml',
};

const server = createServer((req, res) => {
  let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^[\\/]+/, '');
  if (!path) path = 'index.html';
  const file = join(SITE, path);
  try {
    const st = statSync(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-length': st.size });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(0);
const base = process.env.SITE_URL ?? `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const problems = [];
page.on('console', m => { if (['error', 'warning'].includes(m.type())) { problems.push(`${m.type()}: ${m.text()}`); if (process.env.TRACE) console.log('   [console]', m.text().slice(0, 70)); } });
page.on('pageerror', e => problems.push(`pageerror: ${e.message}`));
page.on('response', r => { if (r.status() >= 400) problems.push('http ' + r.status() + ' ' + r.url()); });
page.on('requestfailed', r => problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));

// The anonymous counters are not the subject here (web-tests/stats.mjs checks them): answer them locally.
const statsUrl = readFileSync(join(SITE, 'index.html'), 'utf-8').match(/name="smartchess-stats" content="([^"]+)"/)?.[1];
if (statsUrl) await page.route(statsUrl + '**', route => route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }));

await page.goto(base);
try {
  await page.waitForSelector('.demo-stage .options', { timeout: 15000 });
} catch (e) {
  console.log('home did not render. Page text:', (await page.locator('body').innerText()).slice(0, 300));
  console.log('problems:', problems);
  await browser.close();
  process.exit(1);
}
const tabCount = await page.locator('.demo-tab').count();
const initialRows = await page.locator('.game-row').count();
if (tabCount !== 4 || initialRows !== 0) {
  throw new Error(`Expected 4 demo tabs and 0 user game rows on first visit, got ${tabCount} tabs and ${initialRows} rows`);
}
console.log('home: demo situations', tabCount, '| user rows before login:', initialRows);
await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/home.png` : undefined });

// Switch demo situations inline and open the full interactive demo explorer.
await page.locator('.demo-tab').nth(1).click();
await page.waitForSelector('.demo-stage .opt.open');
await page.locator('.demo-explore-btn').click();
await page.waitForSelector('.review.demo-review .options', { timeout: 15000 });
console.log('demo explorer shown:', (await page.locator('.side-title b').innerText()).slice(0, 80));
await page.getByRole('button', { name: /Next example/ }).first().click();
await page.waitForSelector('.review.demo-review .options', { timeout: 15000 });
await page.locator('.side-top .back').click();
await page.waitForSelector('.demo-stage .options', { timeout: 15000 });

// A challenge link: a position and three moves; playing one reveals them, a broken link says so.
const FEN = 'rnb1k1nr/ppp2ppp/3p2q1/2b3B1/2B1P3/2N2N2/PP3PPP/R2QK2R w KQkq - 2 8';
await page.goto(`${base}#/c?f=${encodeURIComponent(FEN)}&b=e1g1&s=h2h3&t=h2h4`);
await page.waitForSelector('.challenge cg-board', { timeout: 15000 });
const title = await page.locator('.challenge h1').innerText();
if (!/White to move/.test(title)) throw new Error(`challenge title: ${title}`);
await page.getByRole('button', { name: 'Show me the three moves' }).click();
const shown = await page.locator('.challenge-list li').allInnerTexts();
if (shown.length !== 3 || !/Trickiest: h4/.test(shown[2])) throw new Error(`challenge moves: ${shown}`);
await page.goto(`${base}#/c?f=nonsense&b=e1g1`);
await page.waitForSelector('.error', { timeout: 15000 });
console.log('challenge link: position, three moves, bad link refused');
// The trap of the day: its own page opens it, a wrong try is explained, the trap ends it, the result is kept.
await page.goto(`${base}trap.html`);
await page.waitForSelector('.trap cg-board piece', { timeout: 15000 });
const trap = JSON.parse(readFileSync(join(SITE, 'static/traps.json'), 'utf-8'))[0];
await page.goto(`${base}trap.html#/trap/1`);
await page.waitForFunction(() => /#1$/.test(document.querySelector('.trap h1')?.textContent ?? ''));
await page.waitForTimeout(300);
const tryMove = async uci => {
  const box = await page.locator('.trap cg-board').boundingBox();
  const white = trap.fen.split(' ')[1] === 'w';
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)]) {
    const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
    await page.mouse.click(box.x + ((white ? f : 7 - f) + 0.5) * box.width / 8, box.y + ((white ? 7 - r : r) + 0.5) * box.height / 8);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(900);
};
await tryMove(Object.keys(trap.moves).find(u => trap.moves[u].loss && u.length === 4));
if (!/costs too much/.test(await page.locator('.trap-list').innerText())) throw new Error('trap: a bad try is not explained');
await tryMove(trap.trap);
const won = await page.locator('.trap-panel').innerText();
if (!/You found the trap/.test(won) || !won.includes(`${trap.falls[2]}%`) || /null|undefined|NaN/.test(won)) throw new Error(`trap result: ${won}`);
await page.goto(`${base}#/`);
await page.waitForSelector('.trap-banner');
await page.goto(`${base}trap.html#/trap/1`);
await page.waitForFunction(() => /You found the trap/.test(document.querySelector('.trap-panel')?.textContent ?? ''));
console.log('trap of the day: tried, found, remembered');
await page.goto(base);
await page.waitForSelector('.demo-stage .options', { timeout: 15000 });

// QUICK=1 stops here: home, example positions and demo explorer, with no engines, saved games or other sites (GitHub runs this).
if (process.env.QUICK) {
  const broken = problems.filter(p => /^(pageerror|http|requestfailed)/.test(p));
  console.log(broken.length ? `quick check failed: ${broken.slice(0, 10).join(' | ')}` : 'quick check passed');
  await browser.close();
  server.close();
  process.exit(broken.length ? 1 : 0);
}

// Games come straight from Chess.com and Lichess (CORS), under the page's CSP.
async function loadList(source, user) {
  await page.getByRole('tab', { name: source, exact: true }).click();
  await page.fill('.user-form input', user);
  await page.locator('.user-form button[type=submit]').click();
  await page.waitForFunction(() => document.querySelectorAll('.game-row:not(.skeleton)').length > 0 || document.querySelector('.game-list .error, .empty-list'), null, { timeout: 30000 });
  if (await page.locator('.games-toolbar .chip', { hasText: 'All' }).count()) {
    await page.locator('.games-toolbar .chip', { hasText: 'All' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.game-row:not(.skeleton)').length > 0 || document.querySelector('.game-list .error'), null, { timeout: 30000 });
  }
  const err = await page.locator('.game-list .error').count() ? await page.locator('.game-list .error').innerText() : null;
  console.log(`${source} list:`, err ?? `${await page.locator('.game-row').count()} rows`);
}
await loadList('Chess.com', process.env.CHESSCOM_USER ?? 'tommasobersani');
await loadList('Lichess', process.env.LICHESS_USER ?? 'penguingim1');
await page.locator('.input-clear').click();
await page.waitForTimeout(300);

// A pasted PGN is analysed in the browser via the unified Paste PGN tab.
const raw = JSON.parse(readFileSync(new URL(`../data/games/${gameId}.json`, import.meta.url), 'utf-8'));
const color = raw.white.username.toLowerCase() === 'tommasobersani' ? 'white' : 'black';
await page.getByRole('tab', { name: 'Paste PGN', exact: true }).click();
await page.fill('textarea.pgn', raw.pgn);
await page.locator('.side-pick .side-opt').nth(color === 'white' ? 0 : 1).click();
await page.locator('.pgn-form button[type=submit]').click();
const t0 = Date.now();
const seen = new Set();
for (let i = 0; i < 900; i++) {
  const text = (await page.locator('.coach').innerText().catch(() => '')).replace(/\s+/g, ' ');
  if (process.env.TRACE && i % 3 === 0) console.log('   coach:', text.slice(0, 140));
  const msg = text.match(/(Downloading[^%]*%?\)?|Starting the engines|Evaluating every move: \d+\/\d+|Analysing the key moments: \d+\/\d+|Writing the explanations)/)?.[1];
  if (msg && !seen.has(msg.replace(/\d+/g, '#'))) { seen.add(msg.replace(/\d+/g, '#')); console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${msg}`); }
  if (msg?.startsWith('Evaluating') && !globalThis.shotDone && process.env.SHOT_DIR) { globalThis.shotDone = true; await page.screenshot({ path: `${process.env.SHOT_DIR}/progress.png` }); }
  if (await page.locator('.moment-row, .options, .error').count()) break;
  await page.waitForTimeout(1000);
}
console.log(`review finished after ${((Date.now() - t0) / 1000).toFixed(0)} s:`, (await page.locator('.coach').innerText()).replace(/\s+/g, ' ').slice(0, 200));
if (await page.locator('.moment-row').count()) {
  await page.locator('.moment-row').first().click();
  await page.waitForSelector('.footnote');
  if (await page.locator('.footnote button', { hasText: 'rewrite with AI' }).count()) {
    await page.locator('.footnote button', { hasText: 'rewrite with AI' }).first().click();
    await page.waitForFunction(() => /Explanations by/.test(document.querySelector('.footnote')?.innerText ?? ''), null, { timeout: 90000 });
    console.log('AI explanations:', (await page.locator('.footnote').first().innerText()).replace(/\s+/g, ' ').slice(0, 120));
  } else {
    console.log('AI explanations: no proxy configured');
  }
}
await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/review.png` : undefined });
console.log('problems:', problems.length ? problems.slice(0, 10) : 'none');
await browser.close();
server.close();
