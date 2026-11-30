// Visual check: connect to the running dev window over CDP, open the sample family and take
// screenshots in light and dark mode.
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333"; npm run tauri dev
//   node e2e/look.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shots = process.env.SHOTS ?? join(here, 'shots');
mkdirSync(shots, { recursive: true });
const port = process.env.CDP_PORT ?? '9333';

let browser;
for (let i = 0; i < 300 && !browser; i++) {
  try {
    browser = await chromium.connectOverCDP(`http://localhost:${port}`);
  } catch {
    await new Promise((r) => setTimeout(r, 2000));
  }
}
if (!browser) throw new Error('could not connect to the app');
let page;
for (let i = 0; i < 60 && !page; i++) {
  page = browser.contexts()[0]?.pages().find((p) => p.url().includes('localhost'));
  if (!page) await new Promise((r) => setTimeout(r, 1000));
}
page.setDefaultTimeout(30_000);
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));
await page.reload();
await page.getByText('Try the sample family').waitFor();
await page.screenshot({ path: join(shots, '01-start.png') });
await page.getByText('Try the sample family').click();
await page.locator('[data-person]').first().waitFor();
await page.waitForTimeout(800);
await page.screenshot({ path: join(shots, '02-tree.png') });

// select Daniel: lineage highlight + profile
await page.locator('[data-person]', { hasText: 'Daniel' }).first().click();
await page.waitForTimeout(600);
await page.screenshot({ path: join(shots, '03-selected.png') });

// family view of Daniel
await page.locator('[data-person]', { hasText: 'Daniel' }).first().dblclick();
await page.waitForTimeout(1200);
await page.screenshot({ path: join(shots, '04-family.png') });

// closer look around Daniel
await page.locator('.search input').click();
await page.locator('.search input').pressSequentially('Daniel', { delay: 30 });
await page.getByRole('option', { name: /Daniel Mukasa/ }).click();
await page.waitForTimeout(900);
await page.screenshot({ path: join(shots, '04b-close.png') });

await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('set_app_theme', { mode: 'dark' }));
await page.emulateMedia({ colorScheme: 'dark' });
await page.waitForTimeout(600);
await page.screenshot({ path: join(shots, '05-dark.png') });
await page.emulateMedia({ colorScheme: 'light' });
await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('set_app_theme', { mode: 'system' }));

const timing = await page.evaluate(async () => {
  // rough frame-rate while panning with the wheel
  const svg = document.querySelector('.tree-canvas');
  let frames = 0;
  let run = true;
  const count = () => {
    frames++;
    if (run) requestAnimationFrame(count);
  };
  requestAnimationFrame(count);
  const t0 = performance.now();
  for (let i = 0; i < 60; i++) {
    svg.dispatchEvent(new WheelEvent('wheel', { deltaY: i % 20 < 10 ? -40 : 40, clientX: 600, clientY: 400, bubbles: true }));
    await new Promise((r) => requestAnimationFrame(r));
  }
  run = false;
  return { fps: (frames / (performance.now() - t0)) * 1000 };
});
console.log('fps while zooming the sample:', timing.fps.toFixed(0));
console.log('console errors:', errors.length ? errors : 'none');
await browser.close();
