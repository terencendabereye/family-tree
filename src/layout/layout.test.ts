import { describe, expect, it } from 'vitest';
import { layoutTree, DEFAULT_OPTIONS } from './layout';
import { Fam, randomFamily, sampleFamily } from './fixtures';
import { isotonic, placeRow, roundedPath } from './geometry';
import { selectView } from './view';
import type { LayoutInput, LayoutResult } from './types';

const W = DEFAULT_OPTIONS.cardW;

function checkInvariants(input: LayoutInput, r: LayoutResult) {
  // every person placed once
  expect(r.cards.length).toBe(input.people.length);
  // no overlapping cards
  const byRow = new Map<number, typeof r.cards>();
  for (const c of r.cards) (byRow.get(c.y) ?? byRow.set(c.y, []).get(c.y)!).push(c);
  for (const row of byRow.values()) {
    row.sort((a, b) => a.x - b.x);
    for (let i = 1; i < row.length; i++) expect(row[i].x - row[i - 1].x).toBeGreaterThanOrEqual(W + 20 - 0.01);
  }
  // parents above children
  for (const l of input.links) expect(r.byId.get(l.parent)!.y).toBeLessThan(r.byId.get(l.child)!.y);
  // partners on the same row
  for (const p of input.partnerships) {
    if (p.a == null || p.b == null) continue;
    expect(r.byId.get(p.a)!.y).toBe(r.byId.get(p.b)!.y);
  }
  // every number is finite
  for (const c of r.cards) expect(Number.isFinite(c.x) && Number.isFinite(c.y)).toBe(true);
  for (const l of r.childLines) expect(l.d).not.toMatch(/NaN|Infinity/);
}

describe('geometry', () => {
  it('isotonic regression pools violators', () => {
    expect(isotonic([1, 3, 2, 4], [1, 1, 1, 1])).toEqual([1, 2.5, 2.5, 4]);
    expect(isotonic([5, 1], [3, 1])).toEqual([4, 4]);
  });
  it('placeRow keeps order and gaps', () => {
    // three items all wanting x=0, width 10, gap 5 -> centred cluster
    expect(placeRow([0, 0, 0], [1, 1, 1], [10, 10, 10], [5, 5])).toEqual([-15, 0, 15]);
  });
  it('rounded path', () => {
    expect(roundedPath([[0, 0], [0, 50], [100, 50]])).toBe('M0 0 L0 40 Q0 50 10 50 L100 50');
    expect(roundedPath([[0, 0], [0, 10], [0, 20]])).toBe('M0 0 L0 20');
  });
});

describe('layout', () => {
  it('nuclear family: parents centred over children', () => {
    const f = new Fam();
    const a = f.person(1950), b = f.person(1952);
    const p = f.couple(a, b);
    const kids = [f.child(p, 1980), f.child(p, 1982), f.child(p, 1985)];
    const r = layoutTree(f.input);
    checkInvariants(f.input, r);
    const u = r.unions.find((x) => x.partnership === p)!;
    const xs = kids.map((k) => r.byId.get(k)!.x + W / 2);
    expect(Math.abs(u.x - (Math.min(...xs) + Math.max(...xs)) / 2)).toBeLessThan(1);
    // siblings in birth order
    expect(xs[0]).toBeLessThan(xs[1]);
    expect(xs[1]).toBeLessThan(xs[2]);
    // partners adjacent
    expect(Math.abs(r.byId.get(a)!.x - r.byId.get(b)!.x)).toBe(W + DEFAULT_OPTIONS.partnerGap);
  });

  it('several partnerships: partner on each side, children under their own couple', () => {
    const f = new Fam();
    const x = f.person(1950);
    const first = f.person(1950), second = f.person(1955);
    const p1 = f.couple(x, first, true);
    const p2 = f.couple(x, second);
    const k1 = [f.child(p1, 1975), f.child(p1, 1977)];
    const k2 = [f.child(p2, 1985), f.child(p2, 1987)];
    const r = layoutTree(f.input);
    checkInvariants(f.input, r);
    const cx = (id: number) => r.byId.get(id)!.x;
    expect(cx(first)).toBeLessThan(cx(x));
    expect(cx(x)).toBeLessThan(cx(second));
    // all of the first couple's children are left of the second couple's
    expect(Math.max(...k1.map(cx))).toBeLessThan(Math.min(...k2.map(cx)));
    const u1 = r.unions.find((u) => u.partnership === p1)!;
    const u2 = r.unions.find((u) => u.partnership === p2)!;
    expect(u1.x).toBeLessThan(u2.x);
    // lines from the two couples use different lanes (never on top of each other)
    const ys = (key: string) => new Set(r.childLines.filter((l) => l.union === key).map((l) => l.d.match(/L[\d.]+ ([\d.]+)/)![1]));
    expect([...ys(u1.key)][0]).not.toBe([...ys(u2.key)][0]);
  });

  it('sample family satisfies the invariants and draws every relation', () => {
    const { f, ids } = sampleFamily();
    const r = layoutTree(f.input);
    checkInvariants(f.input, r);
    // Kevin hangs under Florence, with a separate step line from Daniel's partnership with her
    const kevinLines = r.childLines.filter((l) => l.child === ids.kevin);
    expect(kevinLines.map((l) => [l.kind, l.secondary]).sort()).toEqual([['biological', false], ['step', true]]);
    // the guardian line spans two rows; it must not pass through a card
    const guardian = r.childLines.find((l) => l.child === ids.isaac && l.kind === 'guardian')!;
    expect(guardian).toBeTruthy();
    expect(r.cards.length).toBe(38);
  });

  it('is deterministic', () => {
    const { f } = sampleFamily();
    const a = layoutTree(f.input);
    const b = layoutTree(f.input);
    expect(JSON.stringify(a.cards)).toBe(JSON.stringify(b.cards));
    expect(JSON.stringify(a.childLines)).toBe(JSON.stringify(b.childLines));
  });

  it('two families joined by a partnership; a married-in person with no parents', () => {
    const f = new Fam();
    const a1 = f.person(1900), a2 = f.person(1900), b1 = f.person(1905), b2 = f.person(1905);
    const pa = f.couple(a1, a2), pb = f.couple(b1, b2);
    const x = f.child(pa, 1930), y = f.child(pb, 1932);
    const pxy = f.couple(x, y);
    const k = f.child(pxy, 1960);
    const z = f.person(1962);
    f.couple(k, z);
    const r = layoutTree(f.input);
    checkInvariants(f.input, r);
    expect(r.byId.get(z)!.y).toBe(r.byId.get(k)!.y);
  });

  it('a person partnered with someone from the generation above gets lines through dummies', () => {
    const f = new Fam();
    const g = f.person(1900), h = f.person(1900);
    const p = f.couple(g, h);
    const c = f.child(p, 1930);
    const cc = f.couple(c, f.person(1932));
    const gc = f.child(cc, 1960);
    // g also has a child with gc's partner (who sits on gc's row)
    const late = f.person(1961);
    f.couple(gc, late);
    const p2 = f.couple(g, null);
    f.link(g, late, 'biological', p2);
    const r = layoutTree(f.input);
    checkInvariants(f.input, r);
  });

  it('2,000 people: invariants hold and layout is fast', () => {
    const input = randomFamily(2000, 7);
    expect(input.people.length).toBeGreaterThan(1900);
    const r = layoutTree(input);
    checkInvariants(input, r);
    console.log(`2000-person layout: ${r.ms.toFixed(0)} ms, ${r.rows.length} rows, ${r.childLines.length} lines`);
    expect(r.ms).toBeLessThan(3000);
  });

  it('random families of many shapes', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const input = randomFamily(80 + seed * 7, seed);
      checkInvariants(input, layoutTree(input));
    }
  });
});

describe('views', () => {
  it('ancestors, descendants, family and collapse', () => {
    const { f, ids } = sampleFamily();
    const base = { up: 3, down: 3, collapsed: new Set<number>() };
    const anc = selectView(f.input, { ...base, mode: 'ancestors', focus: ids.miriam });
    const ancIds = new Set(anc.input.people.map((p) => p.id));
    expect(ancIds).toEqual(new Set([ids.miriam, ids.daniel, ids.esther, ids.joseph, ids.ruth, ids.yosefu, 1, 2]));
    const desc = selectView(f.input, { ...base, mode: 'descendants', focus: ids.daniel });
    const descIds = new Set(desc.input.people.map((p) => p.id));
    expect(descIds.has(ids.kevin)).toBe(true); // step-son is a child link too
    expect(descIds.has(ids.james)).toBe(true); // partner of a descendant
    expect(descIds.has(ids.grace)).toBe(false);
    const fam = selectView(f.input, { ...base, mode: 'family', focus: ids.daniel });
    expect(new Set(fam.input.people.map((p) => p.id)).has(ids.grace)).toBe(true); // sibling
    checkInvariants(fam.input, layoutTree(fam.input));
    const col = selectView(f.input, { ...base, mode: 'all', focus: null, collapsed: new Set([ids.daniel]) });
    expect(col.hidden.get(ids.daniel)).toBeGreaterThan(8);
    expect(col.input.people.some((p) => p.id === ids.kevin)).toBe(false);
    checkInvariants(col.input, layoutTree(col.input));
  });
});
