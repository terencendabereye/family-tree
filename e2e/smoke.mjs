// End-to-end test against the REAL app window (WebView2 over CDP).
//
//   $env:FAMILY_TREE_HOME="<empty temp folder>"; $env:WEBVIEW2_USER_DATA_FOLDER="<temp>";
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333"; npm run tauri dev
//   node e2e/smoke.mjs
//
// FAMILY_TREE_HOME keeps the test's trees and settings out of your own profile.
import { chromium } from 'playwright-core';
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const page = browser.contexts()[0].pages().find((p) => p.url().includes('localhost') || p.url().includes('tauri'));
page.setDefaultTimeout(20_000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const invoke = (cmd, args) => page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]);
const tree = () => invoke('tree_data', {});
const person = async (given) => (await tree()).people.find((p) => p.given === given);

let failures = 0;
let n = 0;
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}: ${e.message.split('\n').filter((l) => !l.includes('waiting for') || true).slice(0, 9).join(' | ')}`);
    await page.screenshot({ path: join(shots, `fail-${failures}.png`) }).catch(() => {});
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  }
}
const assert = (c, m) => {
  if (!c) throw new Error(m);
};
const shot = (name) => page.screenshot({ path: join(shots, `${String(++n).padStart(2, '0')}-${name}.png`) });
const dialog = () => page.getByRole('dialog');
const card = (given) => page.locator('[data-person]', { hasText: given }).first();
const waitFor = async (f, msg, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await f()) return;
    await page.waitForTimeout(150);
  }
  throw new Error(msg);
};

// fill the add dialog and submit
async function addVia(given, surname, { birth, sex, again, existing } = {}) {
  const d = dialog();
  await d.waitFor();
  if (existing) {
    await d.getByRole('tab', { name: 'Someone already in the tree' }).click();
    const input = d.getByRole('combobox').first();
    await input.click();
    await input.pressSequentially(existing, { delay: 20 });
    await page.getByRole('option', { name: new RegExp(existing) }).first().click();
  } else {
    await d.getByLabel('First name(s)').fill(given);
    await d.getByLabel('Surname').fill(surname ?? '');
    if (sex) await d.getByRole('radio', { name: sex, exact: true }).check();
    if (birth) await d.getByLabel('Born').fill(birth);
  }
  await d.getByRole('button', { name: again ? 'Add and add another' : 'Add', exact: true }).click();
}

await page.reload();
await page.getByText('New family tree').waitFor();

await step('create a new empty tree', async () => {
  await page.getByRole('button', { name: 'New family tree' }).click();
  await dialog().getByLabel('Name').fill('E2E family');
  await dialog().getByRole('button', { name: 'Create' }).click();
  await page.getByText('Start with one person').waitFor();
  await shot('empty');
});

await step('add the first person', async () => {
  await page.getByRole('button', { name: 'Add the first person' }).click();
  await addVia('Grace', 'Achan', { birth: '12/03/1960', sex: 'Female' });
  await card('Grace Achan').waitFor();
  const g = await person('Grace');
  assert(g.birth_date === '12 Mar 1960', `birth date normalised, got ${g.birth_date}`);
});

await step('select and add two parents with the + handle; they become a couple', async () => {
  await card('Grace').click();
  await page.locator('[data-add=parent]').click();
  await addVia('Peter', 'Achan', { birth: '1930', sex: 'Male' });
  await card('Peter').waitFor();
  await card('Grace').click();
  await page.keyboard.press('p');
  await addVia('Rose', 'Akello', { birth: 'about 1935', sex: 'Female' });
  await card('Rose').waitFor();
  const t = await tree();
  assert(t.partnerships.length === 1, `expected the parents to become a couple, got ${t.partnerships.length} partnerships`);
});

await step('add a sibling, a partner and children with "add another"', async () => {
  await card('Grace').click();
  await page.keyboard.press('s');
  await addVia('James', 'Achan', { birth: '1963', sex: 'Male' });
  await card('James').waitFor();
  await card('Grace').click();
  await page.keyboard.press('a');
  await addVia('Samuel', 'Okot', { birth: '1958', sex: 'Male' });
  await card('Samuel').waitFor();
  await card('Grace').click();
  await page.keyboard.press('c');
  await addVia('Ruth', 'Okot', { birth: '1985', again: true });
  await addVia('Daniel', 'Okot', { birth: '1988' });
  await card('Daniel').waitFor();
  const t = await tree();
  const daniel = t.people.find((p) => p.given === 'Daniel');
  const parents = t.links.filter((l) => l.child_id === daniel.id);
  assert(parents.length === 2 && parents.every((l) => l.partnership_id != null), 'child should get both partners as parents');
  const james = t.people.find((p) => p.given === 'James');
  assert(t.links.filter((l) => l.child_id === james.id).length === 2, 'sibling shares both parents');
  await shot('family');
});

await step('second partnership: child must choose which partnership', async () => {
  await card('Grace').click();
  await page.keyboard.press('a');
  await addVia('Moses', 'Lubega', { sex: 'Male' });
  await card('Moses').waitFor();
  await card('Grace').click();
  await page.keyboard.press('c');
  await dialog().getByRole('radio', { name: /With Moses Lubega/ }).waitFor();
  assert(await dialog().getByRole('radio', { name: /With Moses Lubega/ }).isChecked(), 'latest partnership preselected');
  await addVia('Joy', 'Lubega', { birth: '2001' });
  await card('Joy').waitFor();
  const t = await tree();
  const joy = t.people.find((p) => p.given === 'Joy');
  const moses = t.people.find((p) => p.given === 'Moses');
  assert(t.links.some((l) => l.child_id === joy.id && l.parent_id === moses.id), 'Joy is a child of Moses');
});

await step('link an existing person as a parent (step-parent) via Change parents', async () => {
  await card('Ruth').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Change parents…' }).click();
  const d = dialog();
  await d.getByText('Parents of Ruth Okot').waitFor();
  const input = d.getByPlaceholder('Add someone in the tree as a parent');
  await input.click();
  await input.pressSequentially('Moses', { delay: 20 });
  await page.getByRole('option', { name: /Moses Lubega/ }).click();
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await waitFor(async () => (await tree()).links.some((l) => l.kind === 'step'), 'step link added');
  await d.getByRole('button', { name: 'Done' }).click();
  await page.locator('.kind-label', { hasText: 'Step' }).first().waitFor();
});

await step('integrity: a third birth parent is refused with a clear message', async () => {
  await card('Ruth').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Change parents…' }).click();
  const d = dialog();
  const stepRow = d.locator('.link-row', { hasText: 'Moses' });
  await stepRow.getByRole('combobox').first().click();
  await page.getByRole('option', { name: 'Birth parent' }).click();
  await page.getByText(/already has two biological parents/).waitFor();
  await d.getByRole('button', { name: 'Done' }).click();
  await page.locator('.banner button').click();
});

await step('edit a partnership by clicking its line', async () => {
  const t = await tree();
  const moses = t.people.find((p) => p.given === 'Moses');
  const ps = t.partnerships.find((p) => p.a === moses.id || p.b === moses.id);
  await page.locator(`.hit[data-partnership="${ps.id}"]`).click({ force: true });
  const d = dialog();
  await d.getByLabel('From').fill('2000');
  await d.getByRole('button', { name: 'Save' }).click();
  await waitFor(async () => (await tree()).partnerships.find((p) => p.id === ps.id).start_sort === 20000000, 'partnership start saved');
  await page.waitForTimeout(400); // let the dialog finish closing
  // the first partnership ended
  const first = t.partnerships.find((p) => p.id !== ps.id && (p.a === moses.id || p.b === moses.id || true) && t.people.some((x) => x.given === 'Samuel' && (x.id === p.a || x.id === p.b)));
  await card('Grace').click();
  await page.locator('.partner-line', { hasText: 'Samuel' }).getByRole('button').last().click();
  await d.getByLabel('Status').waitFor();
  await d.getByLabel('Status').click();
  await page.getByRole('option', { name: 'Divorced' }).click();
  await d.getByLabel('Until').fill('1995');
  await d.getByRole('button', { name: 'Save' }).click();
  await waitFor(async () => (await tree()).partnerships.find((p) => p.id === first.id).end_reason === 'divorced', 'end saved');
  await page.locator('.partner.ended').first().waitFor({ state: 'attached' }); // a flat line has no height, so never 'visible'
  await shot('partnerships');
});

await step('profile editor autosaves details, story and an event', async () => {
  await card('Grace').click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  const occ = page.getByLabel('Occupation');
  await occ.fill('Teacher');
  await occ.press('Tab');
  await waitFor(async () => (await person('Grace')).occupation === 'Teacher', 'occupation saved');
  await page.getByRole('tab', { name: 'Story' }).click();
  await page.locator('.bio-input textarea').fill('Grace grew up in **Gulu** and loved music.');
  await page.getByRole('tab', { name: 'Events' }).click(); // blur saves
  await page.getByRole('button', { name: 'Add an event' }).click();
  await page.getByLabel('What').fill('Makerere University');
  await page.getByLabel('When').fill('1978-1981');
  await page.getByLabel('When').press('Tab');
  const g = await person('Grace');
  const detail = await invoke('person_detail', { id: g.id });
  assert(detail.person.biography?.includes('Gulu'), 'biography saved');
  await waitFor(async () => (await invoke('person_detail', { id: g.id })).events[0]?.date === 'between 1978 and 1981', 'event saved');
  await shot('editor');
  await page.getByRole('button', { name: 'Done editing' }).click();
  await page.locator('.bio', { hasText: 'Gulu' }).waitFor();
});

await step('undo and redo', async () => {
  const before = (await person('Grace')).occupation;
  // undo the event, biography... until the occupation goes
  for (let i = 0; i < 6 && (await person('Grace')).occupation; i++) {
    await page.locator('.tree-canvas').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(250);
  }
  assert(before === 'Teacher' && !(await person('Grace')).occupation, 'undo removed the occupation');
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(200);
  }
  assert((await person('Grace')).occupation === 'Teacher', 'redo restored it');
});

await step('delete a person and undo', async () => {
  await card('James').click();
  await page.keyboard.press('Delete');
  await dialog().getByRole('button', { name: 'Delete' }).click();
  await waitFor(async () => !(await person('James')), 'James deleted');
  await page.waitForTimeout(400); // let the dialog finish closing
  await page.keyboard.press('Control+z');
  await card('James').waitFor();
});

await step('search finds a person by a word in their story', async () => {
  const input = page.locator('.search input');
  await input.click();
  await input.pressSequentially('Gulu', { delay: 30 });
  await page.getByRole('option', { name: /Grace Achan/ }).click();
  await page.locator('.card.selected', { hasText: 'Grace' }).waitFor();
});

await step('People table: sort, filter, check data', async () => {
  await page.getByRole('tab', { name: 'People' }).click();
  await page.locator('[data-person-row]').first().waitFor();
  const count = await page.locator('[data-person-row]').count();
  assert(count === (await tree()).people.length, `all people listed (${count})`);
  await page.getByPlaceholder(/Filter by name/).fill('okot');
  await waitFor(async () => (await page.locator('[data-person-row]').count()) === 3, 'filter to the Okots');
  await page.getByPlaceholder(/Filter by name/).fill('');
  await page.getByRole('button', { name: 'Born' }).click();
  const firstRow = await page.locator('[data-person-row]').first().innerText();
  assert(firstRow.includes('Peter'), `oldest first, got ${firstRow.split('\n')[0]}`);
  await shot('people');
  await page.getByRole('tab', { name: 'Tree' }).click();
});

await step('views: ancestors of Daniel', async () => {
  await card('Daniel').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show their ancestors' }).click();
  await waitFor(async () => (await page.locator('[data-person]').count()) === 5, 'Daniel, 2 parents, 2 grandparents');
  await shot('ancestors');
});

// ---------- photos ----------
const fixtures = join(shots, 'fixtures');
mkdirSync(fixtures, { recursive: true });
const photo = join(fixtures, 'grace at school.png');
copyFileSync(join(here, '..', 'src-tauri', 'icons', '128x128@2x.png'), photo);
const heic = join(fixtures, 'phone.heic');
writeFileSync(heic, 'not a real photo');
const dropOn = async (paths, locator) => {
  const box = await locator.boundingBox();
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  await invoke('plugin:event|emit', {
    event: 'tauri://drag-drop',
    payload: { paths, position: { x: (box.x + box.width / 2) * dpr, y: (box.y + box.height / 2) * dpr } },
  });
};

await step('drop a photo onto a card: stored, linked and used as portrait', async () => {
  await page.getByRole('menuitem').first().isVisible().catch(() => {});
  await page.getByRole('combobox', { name: 'View' }).click();
  await page.getByRole('option', { name: 'Everyone' }).click();
  await card('Grace').waitFor();
  await dropOn([photo], card('Grace'));
  await waitFor(async () => !!(await person('Grace')).portrait_hash, 'Grace has a portrait');
  await page.locator('[data-person] image').first().waitFor({ state: 'attached' });
  const ok = await page.evaluate(async () => {
    const img = document.querySelector('[data-person] image');
    const r = await fetch(img.getAttribute('href'));
    return r.ok && r.headers.get('content-type') === 'image/jpeg';
  });
  assert(ok, 'thumbnail served over ftmedia');
});

await step('HEIC is refused with a clear message', async () => {
  await dropOn([heic], card('Daniel'));
  await page.getByText(/HEIC\/HEIF photos are not supported/).waitFor();
  await page.locator('.banner button').click();
});

await step('viewer: caption, tag a second person, crop their portrait', async () => {
  await card('Grace').click();
  await page.locator('.profile [data-media]').first().click();
  const v = page.locator('.viewer');
  await v.getByLabel('Caption').fill('Grace at school');
  await v.getByLabel('Caption').press('Tab');
  const pick = v.getByPlaceholder('Add a person in this photo');
  await pick.click();
  await pick.pressSequentially('Daniel', { delay: 20 });
  await page.getByRole('option', { name: /Daniel Okot/ }).click();
  await v.getByRole('button', { name: 'Add', exact: true }).click();
  await v.getByRole('button', { name: 'Daniel Okot', exact: true }).click();
  const crop = page.getByRole('dialog', { name: /Portrait of Daniel/ });
  await crop.getByRole('slider').fill('50');
  await crop.getByRole('button', { name: 'Use as portrait' }).click();
  await waitFor(async () => !!(await person('Daniel')).portrait_crop, 'crop saved');
  const media = await invoke('media_list', {});
  assert(media.length === 1 && media[0].caption === 'Grace at school' && media[0].people.length === 2, `media ${JSON.stringify(media.map((m) => [m.caption, m.people.length]))}`);
  await shot('viewer');
  await v.getByRole('button', { name: 'Close' }).click();
  await page.waitForTimeout(400);
});

await step('Photos page lists the photo with its people', async () => {
  await page.getByRole('tab', { name: 'Photos' }).click();
  await page.locator('.media-cell', { hasText: 'Grace at school' }).waitFor();
  await shot('photos');
  await page.getByRole('tab', { name: 'Tree' }).click();
});

// ---------- export, import, backup ----------
const outDir = join(shots, 'out');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const answerDialogs = (save, open) =>
  page.evaluate(([s, o]) => {
    window.__testDialogs = { save: s ? () => s : undefined, open: o ? () => o : undefined };
  }, [save, open]);
const openExport = async () => {
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /Export poster or GEDCOM/ }).click();
  return page.getByRole('dialog', { name: 'Export' });
};

await step('export a PDF poster and a private PNG', async () => {
  const pdf = join(outDir, 'poster.pdf');
  await answerDialogs(pdf, null);
  let d = await openExport();
  await d.getByRole('radio', { name: /Poster as PDF/ }).check();
  await d.getByRole('button', { name: 'Export…' }).click();
  await d.getByText(/Saved 1 page/).waitFor({ timeout: 60_000 });
  assert(readFileSync(pdf).subarray(0, 5).toString() === '%PDF-', 'a PDF file');
  const png = join(outDir, 'poster.png');
  await answerDialogs(png, null);
  await d.getByRole('radio', { name: /Poster as a picture/ }).check();
  await d.getByRole('radio', { name: 'Show as "Private"' }).check();
  await d.getByRole('button', { name: 'Export…' }).click();
  await d.getByText(/Saved a \d+ × \d+ picture/).waitFor({ timeout: 60_000 });
  assert(statSync(png).size > 10_000, 'PNG written');
  await d.getByRole('button', { name: 'Done' }).click();
  await page.waitForTimeout(400);
});

const gdz = join(outDir, 'family.gdz');
await step('export GEDCOM 7 with the photo inside', async () => {
  await answerDialogs(gdz, null);
  const d = await openExport();
  await d.getByRole('radio', { name: /GEDCOM 7/ }).check();
  await d.getByRole('radio', { name: 'Show everything' }).check();
  await d.getByRole('button', { name: 'Export…' }).click();
  await d.getByText(/Saved 9 people, \d+ families and 1 photos/).waitFor();
  await d.getByRole('button', { name: 'Done' }).click();
  await page.waitForTimeout(400);
});

const zip = join(outDir, 'backup.zip');
await step('back up to a zip', async () => {
  await answerDialogs(zip, null);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /Back up to a file/ }).click();
  await page.getByText(/Backed up the tree and 1 photo/).waitFor();
  assert(statSync(zip).size > 1000, 'backup written');
});

await step('import the GEDCOM into a new tree', async () => {
  await page.getByRole('button', { name: 'Close this tree' }).click();
  await answerDialogs(null, gdz);
  await page.getByRole('button', { name: 'Import a GEDCOM file…' }).click();
  await page.getByText('Imported 9 people').waitFor();
  await shot('import-report');
  await page.getByRole('button', { name: 'OK' }).click();
  await page.waitForTimeout(400);
  const t = await tree();
  assert(t.people.length === 9 && t.name === 'family', `imported tree: ${t.name}, ${t.people.length}`);
  const ruth = t.people.find((p) => p.given === 'Ruth');
  assert(t.links.some((l) => l.child_id === ruth.id && l.kind === 'step'), 'step link survived');
  assert((await invoke('media_list', {})).length === 1, 'photo came along');
  await card('Grace').waitFor();
});

await step('restore the backup as a new tree', async () => {
  await page.getByRole('button', { name: 'Close this tree' }).click();
  await answerDialogs(null, zip);
  await page.getByRole('button', { name: 'Restore a backup…' }).click();
  await page.locator('.tree-title', { hasText: 'E2E family' }).waitFor();
  const t = await tree();
  assert(t.people.length === 9, 'all people restored');
  assert((await invoke('media_list', {})).length === 1, 'photo restored');
  await answerDialogs(null, null);
});

console.log('page errors:', errors.length ? errors : 'none');
console.log(failures ? `${failures} step(s) failed` : 'all steps passed');
await browser.close();
process.exit(failures ? 1 : 0);
