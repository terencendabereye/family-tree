// End-to-end test of the web version with several people at once, in Microsoft Edge.
//
//   npm run build:web; cargo build -p family-tree-server
//   $env:FT_DATA="<empty temp folder>"; $env:FT_ADDR="127.0.0.1:8080"; $env:FT_INSECURE_COOKIES="1"
//   target\debug\family-tree-server.exe
//   node e2e/web.mjs
import { chromium } from 'playwright-core';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shots = process.env.SHOTS ?? join(here, 'shots', 'web');
mkdirSync(shots, { recursive: true });
const BASE = process.env.FT_URL ?? 'http://127.0.0.1:8080';

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge', headless: process.env.HEADED ? false : true });
const errors = [];
async function person(name) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('401') && errors.push(`${name}: ${m.text()}`));
  return page;
}

let failures = 0;
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}: ${e.message.split('\n').slice(0, 4).join(' | ')}`);
  }
}
const assert = (c, m) => {
  if (!c) throw new Error(m);
};
const card = (page, text) => page.locator('[data-person]', { hasText: text }).first();

const ann = await person('ann');
const bob = await person('bob');
const cara = await person('cara');
let editorLink = '';
let viewerLink = '';

await step('first run: create the administrator', async () => {
  await ann.goto(BASE);
  await ann.getByRole('heading', { name: 'Set up Family Tree' }).waitFor();
  await ann.getByLabel('Username').fill('ann');
  await ann.getByLabel('Your name').fill('Ann Mukasa');
  await ann.getByLabel('Password', { exact: true }).fill('correct horse');
  await ann.getByLabel('Password again').fill('correct horse');
  await ann.getByRole('button', { name: 'Create account' }).click();
  await ann.getByText('Your families').waitFor();
});

await step('sample family opens in the browser', async () => {
  await ann.getByRole('button', { name: 'Sample family' }).click();
  await card(ann, 'Daniel').waitFor();
  assert((await ann.locator('[data-person]').count()) === 38, 'all 38 people drawn');
  await ann.screenshot({ path: join(shots, '01-tree.png') });
});

await step('owner makes invitation links', async () => {
  await ann.getByRole('button', { name: 'More' }).click();
  await ann.getByRole('menuitem', { name: /Family members and sharing/ }).click();
  const d = ann.getByRole('dialog');
  await d.getByRole('button', { name: 'Make an invitation link' }).click();
  editorLink = await d.locator('.invite-link input').inputValue();
  await d.getByRole('combobox').last().click();
  await ann.getByRole('option', { name: 'Can look' }).click();
  await d.getByRole('button', { name: 'Make an invitation link' }).click();
  await ann.waitForFunction((prev) => document.querySelector('.invite-link input')?.value !== prev, editorLink);
  viewerLink = await d.locator('.invite-link input').inputValue();
  assert(editorLink.includes('?invite=') && viewerLink !== editorLink, 'two links');
  await ann.screenshot({ path: join(shots, '02-members.png') });
  await d.getByRole('button', { name: 'Done' }).click();
});

await step('Bob joins with the editor link and adds someone', async () => {
  await bob.goto(editorLink);
  await bob.getByText("You're invited to").waitFor();
  await bob.getByLabel('Username').fill('bob');
  await bob.getByLabel('Your name').fill('Bob');
  await bob.getByLabel('Password', { exact: true }).fill('bobs password');
  await bob.getByLabel('Password again').fill('bobs password');
  await bob.getByRole('button', { name: 'Create account and join' }).click();
  await bob.locator('.family-row', { hasText: 'Sample family' }).click();
  await card(bob, 'Daniel').waitFor();
  await bob.getByRole('button', { name: 'Add person' }).click();
  const d = bob.getByRole('dialog');
  await d.getByLabel('First name(s)').fill('Newcomer');
  await d.getByLabel('Surname').fill('Okello');
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await card(bob, 'Newcomer').waitFor();
});

await step("Ann sees Bob's change without reloading", async () => {
  await card(ann, 'Newcomer').waitFor({ timeout: 12_000 });
});

await step('undo is per person', async () => {
  const annUndo = ann.getByRole('button', { name: /undo/i }).first();
  assert(await annUndo.isDisabled(), "Ann has nothing of her own to undo");
  await bob.keyboard.press('Control+z');
  await bob.waitForFunction(() => ![...document.querySelectorAll('[data-person]')].some((e) => e.textContent.includes('Newcomer')));
  await ann.waitForFunction(() => ![...document.querySelectorAll('[data-person]')].some((e) => e.textContent.includes('Newcomer')), null, { timeout: 12_000 });
});

await step('Cara joins as a viewer and cannot edit', async () => {
  await cara.goto(viewerLink);
  await cara.getByLabel('Username').fill('cara');
  await cara.getByLabel('Your name').fill('Cara');
  await cara.getByLabel('Password', { exact: true }).fill('caras password');
  await cara.getByLabel('Password again').fill('caras password');
  await cara.getByRole('button', { name: 'Create account and join' }).click();
  await cara.getByText('Can look').waitFor();
  await cara.locator('.family-row', { hasText: 'Sample family' }).click();
  await card(cara, 'Daniel').click();
  await cara.locator('.profile').waitFor();
  assert((await cara.getByRole('button', { name: 'Add person' }).count()) === 0, 'no Add person');
  assert((await cara.locator('[data-add]').count()) === 0, 'no + handles');
  assert((await cara.getByRole('button', { name: 'Edit details' }).count()) === 0, 'no edit button');
  // the server refuses even if the UI were bypassed
  const status = await cara.evaluate(() => fetch(location.pathname.replace(/\/?$/, '') + '/api/t/1/call/add_person', { method: 'POST', headers: { 'x-ft': '1', 'content-type': 'application/json' }, body: '{"row":{"given":"x"}}' }).then((r) => r.status));
  assert(status === 403, `server refused (${status})`);
  await cara.screenshot({ path: join(shots, '03-viewer.png') });
});

await step('Ann uploads a photo; everyone sees it', async () => {
  const photo = join(shots, 'grace.png');
  copyFileSync(join(here, '..', 'src-tauri', 'icons', '128x128@2x.png'), photo);
  await card(ann, 'Grace').click();
  const chooser = ann.waitForEvent('filechooser');
  await ann.locator('.profile .media-thumb.add').click();
  await (await chooser).setFiles(photo);
  await ann.locator('.profile [data-media]').first().waitFor();
  await card(ann, 'Grace').locator('image').waitFor({ state: 'attached' });
  await card(cara, 'Grace').locator('image').waitFor({ state: 'attached', timeout: 12_000 });
  const ok = await cara.evaluate(async () => {
    const href = document.querySelector('[data-person] image').getAttribute('href');
    const r = await fetch(href);
    return r.ok && r.headers.get('content-type') === 'image/jpeg';
  });
  assert(ok, 'viewer can load the thumbnail');
});

await step('download the backup zip for the desktop app', async () => {
  await ann.getByRole('button', { name: 'More' }).click();
  const dl = ann.waitForEvent('download');
  await ann.getByRole('menuitem', { name: /Download for the desktop app/ }).click();
  const file = join(shots, 'backup.zip');
  await (await dl).saveAs(file);
  const bytes = readFileSync(file);
  assert(bytes.subarray(0, 2).toString() === 'PK' && bytes.includes(Buffer.from('tree.db')) && bytes.includes(Buffer.from('media/')), 'zip with tree.db and media');
});

await step('export GEDCOM 7 and a PDF poster as downloads', async () => {
  await ann.getByRole('button', { name: 'More' }).click();
  await ann.getByRole('menuitem', { name: /Export poster or GEDCOM/ }).click();
  const d = ann.getByRole('dialog', { name: 'Export' });
  await d.getByRole('radio', { name: /GEDCOM 7/ }).check();
  let dl = ann.waitForEvent('download');
  await d.getByRole('button', { name: 'Export…' }).click();
  assert((await dl).suggestedFilename().endsWith('.gdz'), 'gdz download');
  await d.getByRole('radio', { name: /Poster as PDF/ }).check();
  dl = ann.waitForEvent('download');
  await d.getByRole('button', { name: 'Export…' }).click();
  const pdf = join(shots, 'poster.pdf');
  await (await dl).saveAs(pdf);
  assert(readFileSync(pdf).subarray(0, 5).toString() === '%PDF-', 'a PDF');
  await d.getByRole('button', { name: 'Done' }).click();
});

await step('upload the backup as a new family', async () => {
  await ann.getByRole('button', { name: 'Close this tree' }).click();
  const chooser = ann.waitForEvent('filechooser');
  await ann.getByRole('button', { name: 'Upload a backup…' }).click();
  await (await chooser).setFiles(join(shots, 'backup.zip'));
  await card(ann, 'Daniel').waitFor();
  await ann.waitForTimeout(500);
  const n = await ann.locator('[data-person]').count();
  assert(n === 38, `restored ${n} people`);
  await ann.getByRole('button', { name: 'Close this tree' }).click();
  await ann.locator('.family-row').nth(1).waitFor();
});

await step('admin adds an account; a wrong password is refused', async () => {
  await ann.getByRole('button', { name: /^Accounts/ }).click();
  const d = ann.getByRole('dialog');
  await d.getByPlaceholder('Username', { exact: true }).fill('dan');
  await d.getByPlaceholder('Name', { exact: true }).fill('Dan');
  await d.getByPlaceholder('Password (8+)').fill('dans password');
  await d.getByRole('button', { name: 'Add account' }).click();
  await d.getByText('@dan').waitFor();
  await ann.screenshot({ path: join(shots, '04-admin.png') });
  await d.getByRole('button', { name: 'Done' }).click();
  const dan = await person('dan');
  await dan.goto(BASE);
  await dan.getByLabel('Username').fill('dan');
  await dan.getByLabel('Password').fill('not it at all');
  await dan.getByRole('button', { name: 'Sign in' }).click();
  await dan.getByText('Wrong username or password').waitFor();
  await dan.getByLabel('Password').fill('dans password');
  await dan.getByRole('button', { name: 'Sign in' }).click();
  await dan.getByText("You're not in any family tree yet").waitFor();
});

await step('phone-sized screen', async () => {
  await bob.setViewportSize({ width: 390, height: 800 });
  await bob.waitForTimeout(500);
  await bob.screenshot({ path: join(shots, '05-phone-before.png') });
  await bob.evaluate(() => [...document.querySelectorAll('[data-person]')].find((e) => e.textContent.includes('Daniel')).dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await bob.locator('.profile').waitFor();
  await bob.screenshot({ path: join(shots, '05-phone.png') });
});

console.log('page errors:', errors.length ? errors : 'none');
console.log(failures ? `${failures} step(s) failed` : 'all steps passed');
await browser.close();
process.exit(failures ? 1 : 0);
