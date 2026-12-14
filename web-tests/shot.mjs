// Screenshots of the exported site at a given viewport. Usage: node web-tests/shot.mjs OUT_DIR WIDTH HEIGHT [demo|home|about]
import { chromium } from 'playwright-core';
import { CHROMIUM, serve } from './serve.mjs';

const [outDir, w, h, what = 'demo'] = process.argv.slice(2);
const site = await serve();
const browser = await chromium.launch({ executablePath: CHROMIUM, headless: true });
const ctx = await browser.newContext({ viewport: { width: +w, height: +h }, deviceScaleFactor: 2, isMobile: +w <= 760, hasTouch: +w <= 760 });
const page = await ctx.newPage();
await page.goto(site.url);
await page.waitForSelector('.demo-stage .options');
const shot = async (name, fullPage = false) => {
  const m = await page.evaluate(() => ({ scrollH: document.documentElement.scrollHeight, innerH: innerHeight, scrollW: document.documentElement.scrollWidth, innerW: innerWidth }));
  console.log(name, JSON.stringify(m));
  await page.screenshot({ path: `${outDir}/${name}-${w}x${h}.png`, fullPage });
};
if (what === 'home') await shot('home', true);
if (what === 'about') { await page.goto(page.url() + '#/about'); await page.waitForTimeout(300); await shot('about', true); }
if (what === 'demo') {
  await page.locator('.demo-explore-btn').click();
  await page.waitForSelector('.review.demo-review .options');
  await shot('demo-explorer');
  await page.locator(+w <= 760 || +h <= 520 ? '.icon-btn.compact-only' : '.tab >> text=Moves').click();
  await shot('demo-moves');
}
await browser.close(); site.close();
