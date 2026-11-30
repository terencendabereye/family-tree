// Performance check with a large tree: builds a ~2,000-person GEDCOM from the layout tests'
// random family, imports it through the start screen and measures load, zoom, pan and select.
// Run against `npm run tauri dev` started as described in smoke.mjs (dev build: uses the test
// hook for the file dialog).
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomFamily } from '../src/layout/fixtures.ts';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.env.SHOTS ?? join(here, 'shots');
mkdirSync(out, { recursive: true });
const N = Number(process.env.PEOPLE ?? 2000);

// ---- GEDCOM of a random family
const fam = randomFamily(N, 11);
const lines = ['0 HEAD', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8'];
const famsOf = new Map();
const famcOf = new Map();
const families = [];
for (const p of fam.partnerships) {
  const kids = fam.links.filter((l) => l.partnership === p.id);
  const f = { id: `F${p.id}`, husb: p.a, wife: p.b, children: [...new Set(kids.map((l) => l.child))], kinds: kids, nopart: false };
  families.push(f);
}
let extra = 100000;
for (const l of fam.links.filter((l) => l.partnership == null)) {
  families.push({ id: `F${extra++}`, husb: l.parent, wife: null, children: [l.child], kinds: [l], nopart: true });
}
for (const f of families) {
  for (const p of [f.husb, f.wife]) if (p != null) (famsOf.get(p) ?? famsOf.set(p, []).get(p)).push(f.id);
  for (const c of f.children) (famcOf.get(c) ?? famcOf.set(c, []).get(c)).push(f);
}
for (const p of fam.people) {
  lines.push(`0 @I${p.id}@ INDI`, `1 NAME Person${p.id} /Family${p.id % 60}/`, `1 SEX ${p.id % 2 ? 'M' : 'F'}`);
  if (p.birthSort) lines.push('1 BIRT', `2 DATE ${Math.floor(p.birthSort / 10000)}`);
  for (const f of famsOf.get(p.id) ?? []) lines.push(`1 FAMS @${f}@`);
  for (const f of famcOf.get(p.id) ?? []) {
    lines.push(`1 FAMC @${f.id}@`);
    if (f.kinds.some((k) => k.child === p.id && k.kind === 'adoptive')) lines.push('2 PEDI adopted');
  }
}
for (const f of families) {
  lines.push(`0 @${f.id}@ FAM`);
  if (f.husb != null) lines.push(`1 HUSB @I${f.husb}@`);
  if (f.wife != null) lines.push(`1 WIFE @I${f.wife}@`);
  if (f.nopart) lines.push('1 _NOPART Y');
  else lines.push('1 MARR Y');
  for (const c of f.children) lines.push(`1 CHIL @I${c}@`);
}
lines.push('0 TRLR');
const ged = join(out, `perf-${N}.ged`);
writeFileSync(ged, lines.join('\n'));
console.log(`GEDCOM: ${fam.people.length} people, ${families.length} families`);

// ---- drive the app
const browser = await chromium.connectOverCDP(`http://localhost:${process.env.CDP_PORT ?? '9333'}`);
const page = browser.contexts()[0].pages().find((p) => p.url().includes('localhost'));
page.setDefaultTimeout(120_000);
await page.reload();
await page.getByText('Import a GEDCOM file…').waitFor();
await page.evaluate((f) => (window.__testDialogs = { open: () => f }), ged);
let t = Date.now();
await page.getByText('Import a GEDCOM file…').click();
await page.getByText(/^Imported \d+ people$/).waitFor();
const importMs = Date.now() - t;
await page.getByRole('button', { name: 'OK' }).click();
t = Date.now();
await page.locator('[data-person]').nth(100).waitFor();
const renderMs = Date.now() - t;
const cards = await page.locator('[data-person]').count();

const fps = (kind) =>
  page.evaluate(async (kind) => {
    const svg = document.querySelector('.tree-canvas');
    const r = svg.getBoundingClientRect();
    let frames = 0;
    let run = true;
    const tick = () => {
      frames++;
      if (run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const t0 = performance.now();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (kind === 'pan') svg.dispatchEvent(new MouseEvent('mousedown', { clientX: cx, clientY: cy, bubbles: true, view: window }));
    for (let i = 0; i < 120; i++) {
      if (kind === 'zoom') svg.dispatchEvent(new WheelEvent('wheel', { deltaY: i % 40 < 20 ? -60 : 60, clientX: cx, clientY: cy, bubbles: true }));
      else window.dispatchEvent(new MouseEvent('mousemove', { clientX: cx + Math.sin(i / 10) * 300, clientY: cy + Math.cos(i / 10) * 200, bubbles: true, view: window }));
      await new Promise((res) => requestAnimationFrame(res));
    }
    if (kind === 'pan') window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, view: window }));
    run = false;
    return (frames / (performance.now() - t0)) * 1000;
  }, kind);

await page.getByRole('button', { name: 'Zoom in' }).click();
await page.getByRole('button', { name: 'Zoom in' }).click();
await page.waitForTimeout(500);
const zoomFps = await fps('zoom');
const panFps = await fps('pan');
// time from the click until the highlighted frame has been drawn
const selectMs = await page.evaluate(async () => {
  const t0 = performance.now();
  document.querySelectorAll('[data-person]')[500].dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return Math.round(performance.now() - t0);
});
await page.locator('.profile').waitFor();
await page.screenshot({ path: join(out, `perf-${N}.png`) });
console.log(JSON.stringify({ people: cards, importMs, renderMs, zoomFps: Math.round(zoomFps), panFps: Math.round(panFps), selectMs }));
await page.getByRole('button', { name: 'Close this tree' }).click();
await browser.close();
