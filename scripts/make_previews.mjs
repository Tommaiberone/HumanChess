// The pictures shown when a link to the site is shared (static/previews/*.png, 1200×630): one for the
// home page, one for the trap of the day and one per demo position, as a question, never with the answer.
// Usage: pnpm run build && CHROMIUM=/usr/bin/google-chrome node scripts/make_previews.mjs   (again when demos.json changes)
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { CHROMIUM } from '../web-tests/serve.mjs';

const STATIC = new URL('../src/smartchess/web/static/', import.meta.url);
const read = f => readFileSync(new URL(f, STATIC));
const font = f => `url(data:font/woff2;base64,${read(`fonts/${f}`).toString('base64')})`;
const pieces = read('dist/chessground.cburnett.css').toString();
const demos = JSON.parse(read('demos.json'));
const KINDS = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

function board(d) {
  const rows = d.fen.split(' ')[0].split('/').map(r => [...r.replace(/\d/g, n => ' '.repeat(+n))]);
  if (d.side === 'black') { rows.reverse(); rows.forEach(r => r.reverse()); }
  return rows.flatMap((r, y) => r.map((p, x) => `<i class="${(x + y) % 2 ? 'dark' : ''}">${p === ' ' ? ''
    : `<piece class="${KINDS[p.toLowerCase()]} ${p === p.toLowerCase() ? 'black' : 'white'}"></piece>`}</i>`)).join('');
}

const html = (d, title, text) => `<style>
  @font-face { font-family: Fraunces; font-weight: 600 700; src: ${font('fraunces-latin.woff2')}; }
  @font-face { font-family: Nunito; font-weight: 400 800; src: ${font('nunito-latin.woff2')}; }
  ${pieces}
  * { box-sizing: border-box; }
  body { margin: 0; width: 1200px; height: 630px; display: flex; gap: 52px; align-items: center; padding: 43px; background: #f4ece1; color: #3a2e26; font-family: Nunito; }
  .cg-wrap { flex: none; width: 544px; height: 544px; display: grid; grid-template-columns: repeat(8, 1fr); border-radius: 14px; overflow: hidden; }
  i { background: #f1dfc4; aspect-ratio: 1; } i.dark { background: #b98b62; }
  piece { display: block; width: 100%; height: 100%; background-size: cover; }
  .side { height: 100%; display: flex; flex-direction: column; justify-content: space-between; padding: 6px 0; }
  .logo { display: flex; align-items: center; gap: 16px; font: 700 36px Fraunces; }
  .logo b { width: 58px; height: 58px; border-radius: 17px; background: #c2603f; color: #fff8ef; display: grid; place-items: center; font: 38px 'Segoe UI Symbol','Noto Sans Symbols 2','DejaVu Sans'; }
  h1 { font: 700 64px/1.08 Fraunces; letter-spacing: -.01em; margin: 0 0 20px; text-wrap: balance; }
  p { margin: 0; font-size: 31px; line-height: 1.35; color: #736052; font-weight: 600; }
  .foot { font-weight: 800; font-size: 27px; color: #a94f31; }
</style><div class="cg-wrap">${board(d)}</div>
<div class="side"><div class="logo"><b>♞</b>HumanChess</div><div><h1>${title}</h1><p>${text}</p></div><div class="foot">humanchess.app</div></div>`;

mkdirSync(new URL('previews/', STATIC), { recursive: true });
const browser = await chromium.launch({ executablePath: CHROMIUM, headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
async function draw(name, ...args) {
  await page.setContent(html(...args));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL(`previews/${name}.png`, STATIC).pathname.replace(/^\/(\w:)/, '$1') });
  console.log('wrote', name);
}
await draw('home', demos.find(d => d.id === 'three-roads') ?? demos[0], 'The best move isn’t always the one to play', 'Free game review: the best, the simplest and the trickiest move.');
await draw('trap', demos.find(d => d.id === 'h4-trap') ?? demos[0], 'Can you find the trap?', 'A new position every day. Three tries, one move most players fall for.');
for (const d of demos) {
  await draw(d.id, d, `${d.side === 'white' ? 'White' : 'Black'} to move. What would you play?`, `${d.opening}, ${d.elo_label.replace('vs', 'against')}`);
}
await browser.close();
