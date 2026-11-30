import type { LayoutInput, LinkKind } from './types';

/** Small helper to describe families in tests. */
export class Fam {
  input: LayoutInput = { people: [], partnerships: [], links: [] };
  private n = 0;
  private ords = new Map<number, number>();

  person(birthYear?: number): number {
    const id = ++this.n;
    this.input.people.push({ id, birthSort: birthYear ? birthYear * 10000 : null });
    return id;
  }

  couple(a: number, b: number | null, ended = false): number {
    const id = this.input.partnerships.length + 1;
    const ord = (x: number) => {
      const v = (this.ords.get(x) ?? 0) + 1;
      this.ords.set(x, v);
      return v;
    };
    this.input.partnerships.push({ id, a, b, ordA: ord(a), ordB: b != null ? ord(b) : null, ended });
    return id;
  }

  link(parent: number, child: number, kind: LinkKind = 'biological', partnership: number | null = null) {
    this.input.links.push({ id: this.input.links.length + 1, parent, child, kind, partnership });
  }

  /** a child of a partnership (both partners linked) */
  child(p: number, birthYear?: number, kind: LinkKind = 'biological'): number {
    const c = this.person(birthYear);
    const ps = this.input.partnerships.find((x) => x.id === p)!;
    for (const parent of [ps.a, ps.b]) if (parent != null) this.link(parent, c, kind, p);
    return c;
  }
}

/** Mirrors the Rust sample family (src-tauri/src/sample.rs) closely enough for layout tests. */
export function sampleFamily() {
  const f = new Fam();
  const edward = f.person(1895), mary = f.person(1900), yosefu = f.person(1890);
  const p0 = f.couple(edward, mary, true);
  const ruth = f.child(p0, 1925), george = f.child(p0, 1928);
  const joseph = f.person(1921);
  f.link(yosefu, joseph);
  const alice = f.person(1932);
  const p1 = f.couple(joseph, ruth);
  const daniel = f.child(p1, 1948), grace = f.child(p1, 1951), samuel = f.child(p1, 1955);
  const pg = f.couple(george, alice);
  f.child(pg, 1960);
  const esther = f.person(1950), florence = f.person(1956), thomas = f.person(1950), agnes = f.person(1958);
  const d1 = f.couple(daniel, esther, true);
  const peter = f.child(d1, 1973), miriam = f.child(d1, 1976);
  const d2 = f.couple(daniel, florence);
  const brian = f.child(d2, 1985);
  f.child(d2, 1988);
  f.child(d2, 1995, 'adoptive');
  const kevin = f.person(1979);
  f.link(florence, kevin);
  f.link(daniel, kevin, 'step', d2);
  const g1 = f.couple(grace, thomas, true);
  f.child(g1, 1978);
  const diana = f.child(g1, 1981);
  const s1 = f.couple(samuel, agnes, true);
  const moses = f.child(s1, 1982);
  f.child(s1, 1986);
  const linda = f.person(1975), james = f.person(1974), henry = f.person(1970), patricia = f.person(1987), paul = f.person(1979);
  const pe = f.couple(peter, linda);
  f.child(pe, 2001);
  f.child(pe, 2004);
  const m1 = f.couple(miriam, james, true);
  f.child(m1, 2000);
  const m2 = f.couple(miriam, henry);
  f.child(m2, 2008);
  const br = f.couple(brian, patricia);
  f.child(br, 2015);
  const isaac = f.person(2010);
  f.link(moses, isaac);
  f.link(grace, isaac, 'guardian');
  const di = f.couple(diana, paul);
  f.child(di, 2009);
  f.child(di, 2012, 'foster');
  return { f, ids: { daniel, esther, florence, kevin, grace, isaac, miriam, james, henry, joseph, ruth, yosefu } };
}

/** Deterministic pseudo-random family of roughly `target` people. */
export function randomFamily(target: number, seed = 1): LayoutInput {
  let s = seed >>> 0 || 1;
  const rnd = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  const f = new Fam();
  let gen: { id: number; year: number }[] = [];
  for (let i = 0; i < 12; i++) gen.push({ id: f.person(1800), year: 1800 });
  const count = () => f.input.people.length;
  while (count() < target && gen.length) {
    const next: { id: number; year: number }[] = [];
    for (const p of gen) {
      if (count() >= target) break;
      if (rnd() < 0.2) continue; // no recorded partner or children
      const partnerships = rnd() < 0.15 ? 2 : 1;
      for (let k = 0; k < partnerships; k++) {
        // now and then two people already in the tree become partners (cousins, for instance)
        const existing = next.length > 4 && rnd() < 0.02 ? next[Math.floor(rnd() * next.length)] : null;
        const partner = existing ? existing.id : f.person(p.year + Math.floor(rnd() * 6));
        if (partner === p.id) continue;
        const pid = f.couple(p.id, partner, k === 0 && partnerships === 2);
        const kids = Math.floor(rnd() * 4.2);
        for (let c = 0; c < kids && count() < target; c++) {
          const year = p.year + 22 + Math.floor(rnd() * 15);
          const kind = rnd() < 0.04 ? 'adoptive' : 'biological';
          next.push({ id: f.child(pid, year, kind), year });
        }
      }
      if (rnd() < 0.05 && count() < target) {
        const year = p.year + 25;
        const c = f.person(year);
        f.link(p.id, c); // a child recorded with one parent only
        next.push({ id: c, year });
      }
    }
    gen = next;
  }
  return f.input;
}
