// Screenshots (and basic checks) of the web version on a phone, in Microsoft Edge with touch.
// Needs the web server on :8080 with an empty data folder (see web.mjs).
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shots = process.env.SHOTS ?? join(here, 'shots', 'mobile');
mkdirSync(shots, { recursive: true });
const BASE = process.env.FT_URL ?? 'http://127.0.0.1:8080';

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge', headless: !process.env.HEADED });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
page.setDefaultTimeout(15_000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
let n = 0;
const problems = [];
async function shot(name) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${String(++n).padStart(2, '0')}-${name}.png`) });
  // nothing may stick out sideways (that makes the whole page wobble on a phone)
  const wide = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    return [...document.querySelectorAll('body *')]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.right > w + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('.tree-stage, .minimap, .tbody, [role=listbox]');
      })
      .slice(0, 3)
      .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} right=${Math.round(e.getBoundingClientRect().right)}`);
  });
  if (wide.length) problems.push(`${name}: wider than the screen: ${wide.join(', ')}`);
}
const step = async (name, f) => {
  try {
    await f();
  } catch (e) {
    problems.push(`${name}: ${e.message.split('\n')[0]}`);
    await page.screenshot({ path: join(shots, `fail-${name}.png`) }).catch(() => {});
  }
};

await page.goto(BASE);
await step('setup', async () => {
  await page.getByLabel('Username').waitFor();
  await shot('setup');
  if (await page.getByLabel('Your name').count()) {
    await page.getByLabel('Username').fill('ann');
    await page.getByLabel('Your name').fill('Ann Mukasa');
    await page.getByLabel('Password', { exact: true }).fill('correct horse');
    await page.getByLabel('Password again').fill('correct horse');
    await page.getByRole('button', { name: 'Create account' }).click();
  } else {
    await page.getByLabel('Username').fill('ann');
    await page.getByLabel('Password').fill('correct horse');
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await page.getByText('Your families').waitFor();
});
await step('families', async () => {
  if (!(await page.locator('.family-row').count())) await page.getByRole('button', { name: 'Sample family' }).tap();
  else await page.locator('.family-row').first().tap();
  await page.locator('[data-person]').first().waitFor();
  await page.getByRole('button', { name: /Close this tree|Back/ }).first().tap();
  await page.getByText('Your families').waitFor();
  await shot('families');
});
await step('tree', async () => {
  await page.locator('.family-row').first().tap();
  await page.locator('[data-person]').first().waitFor();
  await shot('tree');
});
await step('profile', async () => {
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('[data-person]')].find((e) => e.textContent.includes('Daniel'));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.locator('.profile').waitFor();
  await shot('profile');
  await page.locator('.profile').evaluate((e) => e.querySelector('.profile-body').scrollTo(0, 600));
  await shot('profile-scrolled');
});
await step('edit', async () => {
  await page.getByRole('button', { name: 'Edit details' }).tap();
  await page.getByRole('tab', { name: 'Details' }).waitFor();
  await shot('editor');
  await page.getByRole('button', { name: 'Done editing' }).tap();
});
await step('add', async () => {
  await page.locator('.profile').getByRole('button', { name: '+ Child' }).tap();
  await page.getByRole('dialog').waitFor();
  await shot('add-child');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).tap();
});
await step('close-profile', async () => {
  await page.locator('.profile').getByRole('button', { name: 'Close' }).tap();
  await page.locator('.profile').waitFor({ state: 'detached' });
});
await step('people', async () => {
  await page.getByRole('tab', { name: 'People' }).tap();
  await page.locator('[data-person-row]').first().waitFor();
  await shot('people');
});
await step('photos', async () => {
  await page.getByRole('tab', { name: 'Photos' }).tap();
  await shot('photos');
  await page.getByRole('tab', { name: 'Tree' }).tap();
});
await step('menu', async () => {
  await page.getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menu').waitFor();
  await shot('menu');
  await page.getByRole('menuitem', { name: /Family members/ }).tap();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button', { name: 'Make an invitation link' }).tap();
  await shot('members');
  await page.getByRole('button', { name: 'Done' }).tap();
});
await step('export', async () => {
  await page.getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menuitem', { name: /Export/ }).tap();
  await page.getByRole('dialog').waitFor();
  await shot('export');
  await page.getByRole('button', { name: 'Cancel' }).tap();
});
await step('search', async () => {
  await page.getByRole('button', { name: 'Search' }).tap();
  const s = page.locator('.search input');
  await s.waitFor();
  await s.pressSequentially('Mir', { delay: 30 });
  await page.getByRole('option').first().waitFor();
  await shot('search');
  await page.getByRole('option').first().tap();
  await page.locator('.profile').waitFor();
  await page.locator('.profile').getByRole('button', { name: 'Close' }).tap();
});
await step('long-press', async () => {
  // the centre of a card that is on screen
  const { x, y } = await page.evaluate(() => {
    for (const c of document.querySelectorAll('[data-person] .card-bg')) {
      const r = c.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x > 20 && x < innerWidth - 20 && y > 160 && y < innerHeight - 120) return { x, y };
    }
    throw new Error('no card on screen');
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await page.waitForTimeout(800);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.getByRole('menu').waitFor();
  if (await page.locator('.profile').count()) throw new Error('press and hold opened the profile too');
  await shot('long-press-menu');
  await page.keyboard.press('Escape');
});
await step('fab', async () => {
  await page.locator('.profile').getByRole('button', { name: 'Close' }).tap().catch(() => {});
  await page.getByRole('button', { name: 'Add person' }).tap();
  await page.getByRole('dialog').waitFor();
  await shot('fab-add');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).tap();
});
await step('pinch-zoom', async () => {
  // a two-finger zoom through CDP touch events
  const cdp = await ctx.newCDPSession(page);
  const t = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  await t('touchStart', [{ x: 160, y: 450, id: 1 }, { x: 230, y: 450, id: 2 }]);
  for (let i = 1; i <= 8; i++) await t('touchMove', [{ x: 160 - i * 10, y: 450, id: 1 }, { x: 230 + i * 10, y: 450, id: 2 }]);
  await t('touchEnd', []);
  await shot('zoomed');
});

console.log(problems.length ? problems.join('\n') : 'no layout problems found');
console.log('page errors:', errors.length ? errors : 'none');
await browser.close();
