import type { LayoutInput } from './types';

export type ViewMode = 'all' | 'family' | 'ancestors' | 'descendants';

export interface ViewOptions {
  mode: ViewMode;
  focus: number | null;
  /** generations above / below the focus person (family, ancestors, descendants) */
  up: number;
  down: number;
  /** people whose descendants are hidden */
  collapsed: Set<number>;
}

export interface ViewResult {
  input: LayoutInput;
  /** collapsed person -> number of people hidden below them */
  hidden: Map<number, number>;
  /** people with relatives outside the view (for a "more" marker) */
  more: Set<number>;
}

/** Pick the people for a view and keep only the relations among them. */
export function selectView(all: LayoutInput, v: ViewOptions): ViewResult {
  const parents = new Map<number, number[]>();
  const children = new Map<number, number[]>();
  for (const l of all.links) {
    (parents.get(l.child) ?? parents.set(l.child, []).get(l.child)!).push(l.parent);
    (children.get(l.parent) ?? children.set(l.parent, []).get(l.parent)!).push(l.child);
  }
  const partners = new Map<number, number[]>();
  for (const p of all.partnerships) {
    if (p.a == null || p.b == null) continue;
    (partners.get(p.a) ?? partners.set(p.a, []).get(p.a)!).push(p.b);
    (partners.get(p.b) ?? partners.set(p.b, []).get(p.b)!).push(p.a);
  }
  const exists = new Set(all.people.map((p) => p.id));
  const focus = v.focus != null && exists.has(v.focus) ? v.focus : null;

  let keep: Set<number>;
  if (v.mode === 'all' || focus == null) {
    keep = new Set(exists);
  } else {
    keep = new Set([focus]);
    const walk = (start: number[], next: Map<number, number[]>, depth: number, addPartners: boolean) => {
      let frontier = start;
      for (let g = 0; g < depth && frontier.length; g++) {
        const nf: number[] = [];
        for (const id of frontier)
          for (const n of next.get(id) ?? []) {
            if (keep.has(n)) continue;
            keep.add(n);
            nf.push(n);
          }
        if (addPartners) for (const id of nf) for (const q of partners.get(id) ?? []) keep.add(q);
        frontier = nf;
      }
    };
    if (v.mode === 'ancestors') walk([focus], parents, v.up, false);
    if (v.mode === 'descendants') {
      for (const q of partners.get(focus) ?? []) keep.add(q);
      walk([focus], children, v.down, true);
    }
    if (v.mode === 'family') {
      walk([focus], parents, v.up, false);
      for (const q of partners.get(focus) ?? []) keep.add(q);
      walk([focus], children, v.down, true);
      // siblings (and their partners and children, one level)
      const sibs = new Set<number>();
      for (const p of parents.get(focus) ?? []) for (const s of children.get(p) ?? []) if (s !== focus) sibs.add(s);
      for (const s of sibs) {
        keep.add(s);
        for (const q of partners.get(s) ?? []) keep.add(q);
        for (const k of children.get(s) ?? []) keep.add(k);
      }
      // the other partner of each ancestor couple
      for (const id of [...keep]) {
        if ((children.get(id) ?? []).some((c) => keep.has(c))) {
          for (const q of partners.get(id) ?? []) if ((children.get(q) ?? []).some((c) => keep.has(c))) keep.add(q);
        }
      }
    }
  }

  const hidden = new Map<number, number>();
  for (const c of v.collapsed) {
    if (!keep.has(c)) continue;
    let n = 0;
    const stack = [...(children.get(c) ?? [])];
    const seen = new Set<number>();
    while (stack.length) {
      const x = stack.pop()!;
      if (seen.has(x) || x === c) continue;
      seen.add(x);
      if (keep.delete(x)) n++;
      for (const q of partners.get(x) ?? []) {
        // a partner who only joined through x goes too
        const ownParents = (parents.get(q) ?? []).some((p) => keep.has(p));
        if (!ownParents && q !== c && keep.delete(q)) n++;
      }
      stack.push(...(children.get(x) ?? []));
    }
    if (n) hidden.set(c, n);
  }
  if (focus != null) keep.add(focus);

  const more = new Set<number>();
  for (const id of keep) {
    const rel = [...(parents.get(id) ?? []), ...(children.get(id) ?? []), ...(partners.get(id) ?? [])];
    if (rel.some((r) => !keep.has(r)) && !hidden.has(id)) more.add(id);
  }

  const input: LayoutInput = {
    people: all.people.filter((p) => keep.has(p.id)),
    partnerships: all.partnerships
      .map((p) => ({ ...p, a: p.a != null && keep.has(p.a) ? p.a : null, b: p.b != null && keep.has(p.b) ? p.b : null }))
      .filter((p) => p.a != null || p.b != null),
    links: all.links.filter((l) => keep.has(l.parent) && keep.has(l.child)),
  };
  const kept = new Set(input.partnerships.map((p) => p.id));
  input.links = input.links.map((l) => (l.partnership != null && !kept.has(l.partnership) ? { ...l, partnership: null } : l));
  return { input, hidden, more };
}
