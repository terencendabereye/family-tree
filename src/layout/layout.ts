/**
 * Family tree layout.
 *
 * Graph: people + "unions" (one per partnership, one per pair of parents recorded without a
 * partnership, one per single parent). Each child hangs from its *primary* union (the one with
 * the strongest links, biological first); other parents (step, foster, guardian, a second set of
 * adoptive parents) get a secondary line.
 *
 * 1. Blocks: a person and their partners form one rigid row segment (first partnership on one
 *    side, later ones on the other), so partners always sit together.
 * 2. Ranks: parents above children (longest path), blocks without parents pulled down to sit
 *    just above their children; lines spanning several rows get invisible "dummy" items.
 * 3. Order: barycentre sweeps over blocks to reduce crossings (best order kept), siblings by birth.
 * 4. Position: quadratic placement — every item is pulled towards its parents and children,
 *    solved per row exactly with isotonic regression so order and gaps are kept. A final pass
 *    centres parents over their children.
 * 5. Routing: elbow lines with one horizontal lane per union in each gap, so lines from
 *    different couples never run on top of each other.
 */
import { placeRow, roundedPath } from './geometry';
import type {
  LayoutCard,
  LayoutChildLine,
  LayoutInput,
  LayoutOptions,
  LayoutPartnerLine,
  LayoutResult,
  LayoutUnion,
  LinkKind,
} from './types';

export const DEFAULT_OPTIONS: LayoutOptions = {
  cardW: 200,
  cardH: 80,
  partnerGap: 40,
  siblingGap: 24,
  familyGap: 56,
  rowGap: 92,
  dummyW: 10,
  laneStep: 9,
  laneBase: 22,
};

const KIND_SCORE: Record<LinkKind, number> = { biological: 10, adoptive: 8, step: 3, foster: 2, guardian: 1 };
const KIND_PRIORITY: LinkKind[] = ['adoptive', 'step', 'foster', 'guardian'];

interface Union {
  key: string;
  kind: 'partnership' | 'pair' | 'single';
  partnership: number | null;
  /** known parents present in the layout, 1 or 2 */
  parents: number[];
  ended: boolean;
  block?: Block;
  rels: ChildRel[];
}

interface ChildRel {
  union: Union;
  child: number;
  kind: LinkKind;
  secondary: boolean;
  via: Block[];
}

interface Block {
  idx: number;
  members: number[];
  pos: Map<number, number>;
  rank: number;
  left: number;
  width: number;
  dummy: boolean;
  birth: number;
  /** keys of the union groups this block hangs from (for sibling gaps) */
  inGroups: Set<string>;
  down: Edge[];
  up: Edge[];
}

interface Edge {
  upper: Block;
  lower: Block;
  /** union whose anchor is the upper end, or null when the upper end is a dummy */
  union: Union | null;
  /** person at the lower end, or null when it is a dummy */
  person: number | null;
  group: string;
  w: number;
}

export function layoutTree(input: LayoutInput, opts: Partial<LayoutOptions> = {}): LayoutResult {
  const t0 = performance.now();
  const o: LayoutOptions = { ...DEFAULT_OPTIONS, ...opts };
  const W = o.cardW;
  const H = o.cardH;
  const step = W + o.partnerGap;

  const present = new Set(input.people.map((p) => p.id));
  const birthOf = new Map(input.people.map((p) => [p.id, p.birthSort ?? 0]));
  const birth = (id: number) => birthOf.get(id) || 99999999;

  // ---------- unions ----------
  const unions = new Map<string, Union>();
  const partnershipById = new Map(input.partnerships.map((p) => [p.id, p]));
  const pairPartnership = new Map<string, number>();
  for (const p of input.partnerships) {
    if (p.a != null && p.b != null) pairPartnership.set(pairKey(p.a, p.b), p.id);
  }
  const partnershipUnion = (pid: number): Union | null => {
    const key = `p${pid}`;
    let u = unions.get(key);
    if (!u) {
      const p = partnershipById.get(pid);
      if (!p) return null;
      const parents = [p.a, p.b].filter((x): x is number => x != null && present.has(x));
      if (!parents.length) return null;
      u = { key, kind: 'partnership', partnership: pid, parents, ended: !!p.ended, rels: [] };
      unions.set(key, u);
    }
    return u;
  };
  const otherUnion = (parents: number[]): Union => {
    if (parents.length === 2) {
      const pid = pairPartnership.get(pairKey(parents[0], parents[1]));
      if (pid != null) {
        const u = partnershipUnion(pid);
        if (u) return u;
      }
    }
    const sorted = [...parents].sort((a, b) => a - b);
    const key = parents.length === 2 ? `v${sorted[0]}-${sorted[1]}` : `s${parents[0]}`;
    let u = unions.get(key);
    if (!u) {
      u = { key, kind: parents.length === 2 ? 'pair' : 'single', partnership: null, parents: sorted, ended: false, rels: [] };
      unions.set(key, u);
    }
    return u;
  };
  for (const p of input.partnerships) partnershipUnion(p.id);

  const linksByChild = new Map<number, typeof input.links>();
  for (const l of input.links) {
    if (!present.has(l.parent) || !present.has(l.child)) continue;
    if (!linksByChild.has(l.child)) linksByChild.set(l.child, []);
    linksByChild.get(l.child)!.push(l);
  }
  for (const [child, links] of linksByChild) {
    const groups = new Map<string, { u: Union; kinds: LinkKind[] }>();
    const add = (u: Union, k: LinkKind) => {
      if (!groups.has(u.key)) groups.set(u.key, { u, kinds: [] });
      groups.get(u.key)!.kinds.push(k);
    };
    const loose: typeof links = [];
    for (const l of links) {
      const pu = l.partnership != null ? partnershipUnion(l.partnership) : null;
      if (pu && pu.parents.includes(l.parent)) add(pu, l.kind);
      else loose.push(l);
    }
    // two loose parents with the same kind are a pair; the rest are single parents
    for (const kind of ['biological', 'adoptive'] as LinkKind[]) {
      const same = loose.filter((l) => l.kind === kind);
      if (same.length === 2) {
        const u = otherUnion([same[0].parent, same[1].parent]);
        add(u, kind);
        add(u, kind);
        for (const l of same) loose.splice(loose.indexOf(l), 1);
      }
    }
    for (const l of loose) add(otherUnion([l.parent]), l.kind);

    const scored = [...groups.values()].map((g) => ({
      ...g,
      score: g.kinds.reduce((s, k) => s + KIND_SCORE[k], 0) + (g.u.kind === 'partnership' ? 0.5 : 0),
    }));
    scored.sort((a, b) => b.score - a.score || (a.u.key < b.u.key ? -1 : 1));
    scored.forEach((g, i) => {
      const kind = KIND_PRIORITY.find((k) => g.kinds.includes(k)) ?? 'biological';
      g.u.rels.push({ union: g.u, child, kind, secondary: i > 0, via: [] });
    });
  }

  // ---------- blocks ----------
  const uf = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (uf.get(r) !== r) r = uf.get(r)!;
    let c = x;
    while (uf.get(c) !== r) {
      const n = uf.get(c)!;
      uf.set(c, r);
      c = n;
    }
    return r;
  };
  for (const p of input.people) uf.set(p.id, p.id);
  const partnersOf = new Map<number, { id: number; ord: number }[]>();
  for (const u of unions.values()) {
    if (u.parents.length !== 2) continue;
    const [a, b] = u.parents;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) uf.set(ra, rb);
    const p = u.partnership != null ? partnershipById.get(u.partnership) : undefined;
    const ordFor = (x: number) => {
      if (!p) return 1000 + (u.rels.length ? 0 : 1);
      const ord = p.a === x ? p.ordA : p.ordB;
      return (ord ?? 50) * 1e9 + (p.startSort ?? 0) / 100 + p.id / 1e6;
    };
    for (const [x, y] of [[a, b], [b, a]]) {
      if (!partnersOf.has(x)) partnersOf.set(x, []);
      partnersOf.get(x)!.push({ id: y, ord: ordFor(x) });
    }
  }
  for (const l of partnersOf.values()) l.sort((a, b) => a.ord - b.ord || a.id - b.id);

  const comps = new Map<number, number[]>();
  for (const p of [...input.people].sort((a, b) => a.id - b.id)) {
    const r = find(p.id);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r)!.push(p.id);
  }
  const blocks: Block[] = [];
  const blockOf = new Map<number, Block>();
  const newBlock = (members: number[], dummy: boolean): Block => {
    const b: Block = {
      idx: blocks.length,
      members,
      pos: new Map(members.map((m, i) => [m, i])),
      rank: 0,
      left: 0,
      width: dummy ? o.dummyW : members.length * W + (members.length - 1) * o.partnerGap,
      dummy,
      birth: members.length ? Math.min(...members.map(birth)) : 0,
      inGroups: new Set(),
      down: [],
      up: [],
    };
    blocks.push(b);
    return b;
  };
  for (const members of comps.values()) {
    const b = newBlock(orderBlock(members, partnersOf, birth), false);
    for (const m of members) blockOf.set(m, b);
  }
  for (const u of unions.values()) u.block = blockOf.get(u.parents[0]);

  // ---------- ranks ----------
  const realBlocks = blocks.slice();
  const succ = new Map<Block, Set<Block>>();
  const pred = new Map<Block, Set<Block>>();
  for (const b of realBlocks) {
    succ.set(b, new Set());
    pred.set(b, new Set());
  }
  for (const u of unions.values()) {
    for (const r of u.rels) {
      const lower = blockOf.get(r.child)!;
      if (lower === u.block) continue;
      succ.get(u.block!)!.add(lower);
      pred.get(lower)!.add(u.block!);
    }
  }
  const indeg = new Map(realBlocks.map((b) => [b, pred.get(b)!.size]));
  const topo: Block[] = [];
  const queue = realBlocks.filter((b) => indeg.get(b) === 0);
  const done = new Set<Block>();
  while (topo.length < realBlocks.length) {
    if (!queue.length) {
      // a cycle (only possible with odd data): break it at the lowest remaining block
      const rest = realBlocks.find((b) => !done.has(b))!;
      queue.push(rest);
      indeg.set(rest, 0);
    }
    const b = queue.shift()!;
    if (done.has(b)) continue;
    done.add(b);
    topo.push(b);
    for (const s of succ.get(b)!) {
      if (done.has(s)) continue;
      indeg.set(s, indeg.get(s)! - 1);
      if (indeg.get(s)! <= 0) queue.push(s);
    }
  }
  const topoIndex = new Map(topo.map((b, i) => [b, i]));
  for (const b of topo) {
    let r = 0;
    for (const p of pred.get(b)!) if (topoIndex.get(p)! < topoIndex.get(b)!) r = Math.max(r, p.rank + 1);
    b.rank = r;
  }
  // pull parentless blocks down to just above their children
  for (let i = topo.length - 1; i >= 0; i--) {
    const b = topo[i];
    const below = [...succ.get(b)!].filter((s) => topoIndex.get(s)! > i);
    if (pred.get(b)!.size === 0 && below.length) b.rank = Math.max(b.rank, Math.min(...below.map((s) => s.rank)) - 1);
  }
  const minRank = Math.min(0, ...realBlocks.map((b) => b.rank));
  for (const b of realBlocks) b.rank -= minRank;

  // ---------- edges and dummies ----------
  const edges: Edge[] = [];
  const addEdge = (upper: Block, lower: Block, union: Union | null, person: number | null, group: string, w: number) => {
    const e: Edge = { upper, lower, union, person, group, w };
    edges.push(e);
    upper.down.push(e);
    lower.up.push(e);
    lower.inGroups.add(group);
  };
  for (const u of unions.values()) {
    const ub = u.block!;
    const chains = new Map<number, Block[]>();
    for (const r of u.rels) {
      const lower = blockOf.get(r.child)!;
      const w = r.secondary ? 0.25 : 1;
      const chainW = Math.max(w, 0.6); // lines through other rows should run straight
      if (lower.rank <= ub.rank) continue; // odd data: no line routing through rows
      if (lower.rank === ub.rank + 1) {
        addEdge(ub, lower, u, r.child, u.key, w);
        continue;
      }
      let chain = chains.get(lower.rank);
      if (!chain) {
        chain = [];
        let prev = ub;
        for (let k = ub.rank + 1; k < lower.rank; k++) {
          const d = newBlock([], true);
          d.rank = k;
          addEdge(prev, d, prev === ub ? u : null, null, prev === ub ? u.key : `d${prev.idx}`, chainW);
          chain.push(d);
          prev = d;
        }
        chains.set(lower.rank, chain);
      }
      r.via = chain;
      const last = chain[chain.length - 1];
      addEdge(last, lower, null, r.child, `d${last.idx}`, chainW);
    }
  }

  // local x of the upper / lower end of an edge
  const unionLocal = (u: Union): { x: number; y: number; adjacent: boolean } => {
    const b = u.block!;
    const idx = u.parents.map((p) => b.pos.get(p)!).sort((a, c) => a - c);
    if (idx.length === 2) {
      if (idx[1] - idx[0] === 1) return { x: idx[1] * step - o.partnerGap / 2, y: H / 2, adjacent: true };
      return { x: (idx[0] * step + idx[1] * step) / 2 + W / 2, y: H + 10, adjacent: false };
    }
    return { x: idx[0] * step + W / 2, y: H, adjacent: true };
  };
  const upX = (e: Edge) => (e.union ? unionLocal(e.union).x : o.dummyW / 2);
  const lowX = (e: Edge) => (e.person != null ? e.lower.pos.get(e.person)! * step + W / 2 : o.dummyW / 2);

  // ---------- ordering ----------
  const maxRank = Math.max(0, ...blocks.map((b) => b.rank));
  const rows: Block[][] = Array.from({ length: maxRank + 1 }, () => []);
  {
    // initial order: depth-first from the top, children in birth order
    const seen = new Set<Block>();
    const visit = (b: Block) => {
      if (seen.has(b)) return;
      seen.add(b);
      rows[b.rank].push(b);
      const kids = b.down.map((e) => e.lower).sort((x, y) => x.birth - y.birth || x.idx - y.idx);
      for (const k of kids) visit(k);
    };
    const roots = blocks.filter((b) => !b.dummy && b.up.length === 0).sort((x, y) => x.rank - y.rank || x.birth - y.birth || x.idx - y.idx);
    for (const r of roots) visit(r);
    for (const b of blocks) visit(b);
  }

  const gapBetween = (a: Block, b: Block) => {
    if (a.dummy && b.dummy) return 6;
    if (a.dummy || b.dummy) return 14;
    for (const g of a.inGroups) if (b.inGroups.has(g)) return o.siblingGap;
    return o.familyGap;
  };
  const pack = (row: Block[]) => {
    let x = 0;
    row.forEach((b, i) => {
      if (i > 0) x += gapBetween(row[i - 1], b);
      b.left = x;
      x += b.width;
    });
  };
  rows.forEach(pack);

  const mirrorIfBetter = (b: Block) => {
    if (b.members.length < 2) return;
    const pts: { i: number; x: number }[] = [];
    for (const e of b.up) {
      if (e.person == null) continue;
      pts.push({ i: b.pos.get(e.person)!, x: e.upper.left + upX(e) });
    }
    let inv = 0;
    let ok = 0;
    for (let i = 0; i < pts.length; i++)
      for (let j = 0; j < pts.length; j++) {
        if (pts[i].i < pts[j].i) {
          if (pts[i].x > pts[j].x + 1) inv++;
          else if (pts[i].x < pts[j].x - 1) ok++;
        }
      }
    if (inv > ok) {
      b.members.reverse();
      b.pos = new Map(b.members.map((m, i) => [m, i]));
    }
  };

  const sortRow = (r: number, dir: 'down' | 'up') => {
    const row = rows[r];
    const key = new Map<Block, number>();
    const tie = new Map<Block, number>();
    for (const b of row) {
      if (dir === 'down') mirrorIfBetter(b);
      const es = dir === 'down' ? b.up : b.down;
      let s = 0;
      let w = 0;
      for (const e of es) {
        const x = dir === 'down' ? e.upper.left + upX(e) : e.lower.left + lowX(e);
        s += x * e.w;
        w += e.w;
      }
      key.set(b, w > 0 ? s / w : b.left + b.width / 2);
      tie.set(b, b.birth);
    }
    const before = new Map(row.map((b, i) => [b, i]));
    row.sort((a, b) => key.get(a)! - key.get(b)! || tie.get(a)! - tie.get(b)! || before.get(a)! - before.get(b)!);
    pack(row);
  };

  const crossings = () => {
    let total = 0;
    for (let r = 0; r < maxRank; r++) {
      const es: [number, number][] = [];
      for (const b of rows[r]) for (const e of b.down) es.push([e.upper.left + upX(e), e.lower.left + lowX(e)]);
      for (let i = 0; i < es.length; i++)
        for (let j = i + 1; j < es.length; j++) if ((es[i][0] - es[j][0]) * (es[i][1] - es[j][1]) < 0) total++;
    }
    return total;
  };
  const snapshot = () => rows.map((row) => row.map((b) => ({ b, members: [...b.members] })));
  let best = snapshot();
  let bestCross = crossings();
  for (let it = 0; it < 8 && bestCross > 0; it++) {
    for (let r = 1; r <= maxRank; r++) sortRow(r, 'down');
    for (let r = maxRank - 1; r >= 0; r--) sortRow(r, 'up');
    const c = crossings();
    if (c < bestCross) {
      bestCross = c;
      best = snapshot();
    }
  }
  best.forEach((row, r) => {
    rows[r] = row.map(({ b, members }) => {
      b.members = members;
      b.pos = new Map(members.map((m, i) => [m, i]));
      return b;
    });
    pack(rows[r]);
  });

  // ---------- positioning ----------
  const placeWith = (r: number, useUp: boolean, useDown: boolean) => {
    const row = rows[r];
    const desired: number[] = [];
    const weights: number[] = [];
    for (const b of row) {
      let s = 0;
      let w = 0;
      if (useUp) {
        for (const e of b.up) {
          s += (e.upper.left + upX(e) - lowX(e)) * e.w;
          w += e.w;
        }
      }
      if (useDown && b.down.length) {
        const groups = new Map<string, { min: number; max: number; w: number; local: number }>();
        for (const e of b.down) {
          const x = e.lower.left + lowX(e);
          const g = groups.get(e.group);
          if (g) {
            g.min = Math.min(g.min, x);
            g.max = Math.max(g.max, x);
            g.w += e.w;
          } else groups.set(e.group, { min: x, max: x, w: e.w, local: upX(e) });
        }
        for (const g of groups.values()) {
          s += ((g.min + g.max) / 2 - g.local) * g.w;
          w += g.w;
        }
      }
      if (w > 0) {
        desired.push(s / w);
        weights.push(w);
      } else {
        desired.push(b.left);
        weights.push(0.01);
      }
    }
    const gaps = row.slice(1).map((b, i) => gapBetween(row[i], b));
    const lefts = placeRow(desired, weights, row.map((b) => b.width), gaps);
    row.forEach((b, i) => (b.left = lefts[i]));
  };
  for (let it = 0; it < 24; it++) {
    for (let r = 0; r <= maxRank; r++) placeWith(r, true, true);
    for (let r = maxRank; r >= 0; r--) placeWith(r, true, true);
  }
  for (let r = maxRank - 1; r >= 0; r--) placeWith(r, false, true);
  for (let r = 1; r <= maxRank; r++) placeWith(r, true, false);
  for (let r = maxRank - 1; r >= 0; r--) placeWith(r, false, true);

  const minLeft = Math.min(...blocks.map((b) => b.left));
  for (const b of blocks) b.left -= minLeft;

  // ---------- lanes and row heights ----------
  interface Hop {
    src: number;
    dests: number[];
    lane: number;
  }
  const hops = new Map<string, Hop>(); // key: group
  const hopsByGap: Hop[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const e of edges) {
    const src = e.upper.left + upX(e);
    const dst = e.lower.left + lowX(e);
    let h = hops.get(e.group);
    if (!h) {
      h = { src, dests: [], lane: 0 };
      hops.set(e.group, h);
      hopsByGap[e.upper.rank].push(h);
    }
    h.dests.push(dst);
  }
  const laneCount: number[] = [];
  hopsByGap.forEach((list, r) => {
    const iv = list.map((h) => ({ h, a: Math.min(h.src, ...h.dests), b: Math.max(h.src, ...h.dests) }));
    iv.sort((x, y) => x.a - y.a || x.b - y.b);
    const ends: number[] = [];
    for (const v of iv) {
      let lane = ends.findIndex((end) => end + 14 < v.a);
      if (lane < 0) {
        lane = ends.length;
        ends.push(v.b);
      } else ends[lane] = v.b;
      v.h.lane = lane;
    }
    laneCount[r] = ends.length;
  });
  const rowY: number[] = [0];
  for (let r = 1; r <= maxRank; r++) {
    const lanes = laneCount[r - 1] || 1;
    const gap = Math.max(o.rowGap, o.laneBase * 2 + (lanes - 1) * o.laneStep);
    rowY.push(rowY[r - 1] + H + gap);
  }
  const busY = (r: number, lane: number) => rowY[r] + H + o.laneBase + lane * o.laneStep;

  // ---------- output ----------
  const cards: LayoutCard[] = [];
  const byId = new Map<number, LayoutCard>();
  for (const b of blocks) {
    if (b.dummy) continue;
    b.members.forEach((m, i) => {
      const c: LayoutCard = { id: m, x: b.left + i * step, y: rowY[b.rank], w: W, h: H, rank: b.rank };
      cards.push(c);
      byId.set(m, c);
    });
  }
  cards.sort((a, b) => a.id - b.id);

  const outUnions: LayoutUnion[] = [];
  const partnerLines: LayoutPartnerLine[] = [];
  const childLines: LayoutChildLine[] = [];
  for (const u of [...unions.values()].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const b = u.block!;
    const loc = unionLocal(u);
    const ax = b.left + loc.x;
    const ay = rowY[b.rank] + loc.y;
    outUnions.push({ key: u.key, x: ax, y: ay, partnership: u.partnership, kind: u.kind, parents: u.parents, ended: u.ended, childCount: u.rels.length });
    if (u.kind === 'partnership' && u.parents.length === 2) {
      const [ca, cb] = u.parents.map((p) => byId.get(p)!).sort((x, y) => x.x - y.x);
      const y = rowY[b.rank];
      const d = loc.adjacent
        ? `M${ca.x + W} ${y + H / 2} H${cb.x}`
        : roundedPath([
            [ca.x + W / 2, y + H],
            [ca.x + W / 2, y + H + 10],
            [cb.x + W / 2, y + H + 10],
            [cb.x + W / 2, y + H],
          ], 6);
      const pr = partnershipById.get(u.partnership!)!;
      partnerLines.push({ partnership: u.partnership!, a: pr.a!, b: pr.b!, d, ended: u.ended, adjacent: loc.adjacent });
    }
    for (const r of u.rels) {
      const c = byId.get(r.child)!;
      if (c.rank <= b.rank) continue;
      const cx = c.x + W / 2;
      const pts: [number, number][] = [[ax, ay]];
      let x = ax;
      let rank = b.rank;
      let lane = hops.get(u.key)?.lane ?? 0;
      for (const d of r.via) {
        const dx = d.left + o.dummyW / 2;
        pts.push([x, busY(rank, lane)], [dx, busY(rank, lane)]);
        x = dx;
        rank = d.rank;
        lane = hops.get(`d${d.idx}`)?.lane ?? 0;
      }
      pts.push([x, busY(rank, lane)], [cx, busY(rank, lane)], [cx, c.y]);
      childLines.push({
        key: `${u.key}>${r.child}`,
        child: r.child,
        union: u.key,
        parents: u.parents,
        d: roundedPath(pts, 10),
        kind: r.kind,
        secondary: r.secondary,
        label: { x: cx, y: c.y - 11 },
      });
    }
  }
  const width = Math.max(0, ...cards.map((c) => c.x + W));
  const height = Math.max(0, ...cards.map((c) => c.y + H));
  return {
    cards,
    byId,
    unions: outUnions,
    partnerLines,
    childLines,
    width,
    height,
    rows: rows.map((row) => row.flatMap((b) => b.members)),
    ms: performance.now() - t0,
  };
}

function pairKey(a: number, b: number) {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

/** Order a group of partners: the most-partnered person in the middle, their first partner on
 * one side, later partners on the other; partners of partners further out on the same side. */
function orderBlock(members: number[], partnersOf: Map<number, { id: number }[]>, birth: (id: number) => number): number[] {
  if (members.length === 1) return members;
  const inBlock = new Set(members);
  const ps = (id: number) => (partnersOf.get(id) ?? []).map((p) => p.id).filter((x) => inBlock.has(x));
  const center = [...members].sort((a, b) => ps(b).length - ps(a).length || birth(a) - birth(b) || a - b)[0];
  const line: number[] = [center];
  const placed = new Set([center]);
  const queue: { id: number; side: -1 | 1 }[] = [];
  const first = ps(center);
  first.forEach((q, i) => {
    if (placed.has(q)) return;
    placed.add(q);
    if (i === 0 && first.length > 1) {
      line.unshift(q);
      queue.push({ id: q, side: -1 });
    } else {
      line.push(q);
      queue.push({ id: q, side: 1 });
    }
  });
  while (queue.length) {
    const { id, side } = queue.shift()!;
    for (const q of ps(id)) {
      if (placed.has(q)) continue;
      placed.add(q);
      if (side < 0) line.unshift(q);
      else line.push(q);
      queue.push({ id: q, side });
    }
  }
  for (const m of members) if (!placed.has(m)) line.push(m);
  return line;
}
