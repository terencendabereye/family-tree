import type { LayoutInput, LinkKind } from './layout/types';

export type Sex = 'female' | 'male' | 'other' | 'unknown';

export interface PersonRow {
  id: number;
  given: string | null;
  middle: string | null;
  surname: string | null;
  birth_surname: string | null;
  nickname: string | null;
  prefix: string | null;
  suffix: string | null;
  sex: Sex;
  living: 'auto' | 'yes' | 'no';
  birth_date: string | null;
  birth_sort: number | null;
  birth_place: string | null;
  death_date: string | null;
  death_sort: number | null;
  death_place: string | null;
  occupation: string | null;
  summary: string | null;
  portrait_media: number | null;
  portrait_crop: string | null;
  portrait_hash: string | null;
  portrait_w: number | null;
  portrait_h: number | null;
  is_living: boolean;
}

export interface MediaRow {
  id: number;
  hash: string;
  file_name: string | null;
  mime: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
  date_taken: string | null;
  caption: string | null;
  description: string | null;
  created: number;
  /** only in the media list */
  people?: { link: number; person: number; rect: string | null }[];
  /** only in a person's detail */
  link_id?: number;
}

export type PartnershipKind = 'married' | 'partners' | 'engaged' | 'other';

export interface PartnershipRow {
  id: number;
  a: number | null;
  b: number | null;
  kind: PartnershipKind;
  start_date: string | null;
  start_sort: number | null;
  start_place: string | null;
  end_date: string | null;
  end_reason: 'separated' | 'divorced' | 'widowed' | 'other' | null;
  notes: string | null;
  ord_a: number | null;
  ord_b: number | null;
}

export interface LinkRow {
  id: number;
  parent_id: number;
  child_id: number;
  kind: LinkKind;
  partnership_id: number | null;
  start_date: string | null;
  end_date: string | null;
  notes: string | null;
}

export interface TreeData {
  name: string;
  people: PersonRow[];
  partnerships: PartnershipRow[];
  links: LinkRow[];
}

export interface FullPerson extends Omit<PersonRow, 'is_living' | 'portrait_hash' | 'portrait_w' | 'portrait_h'> {
  baptism_date: string | null;
  baptism_place: string | null;
  cause_of_death: string | null;
  burial_date: string | null;
  burial_place: string | null;
  biography: string | null;
  notes: string | null;
}

export interface PersonDetail {
  person: FullPerson;
  names: Record<string, unknown>[];
  events: { id: number; kind: string; title: string | null; date: string | null; place: string | null; description: string | null }[];
  contacts: Record<string, unknown>[];
  custom: Record<string, unknown>[];
  media: MediaRow[];
}

export const yearOf = (sort: number | null | undefined) => (sort ? Math.floor(sort / 10000) : null);

export function displayName(p: Pick<PersonRow, 'given' | 'surname' | 'nickname'> | undefined): string {
  if (!p) return 'Unknown';
  const name = [p.given || p.nickname, p.surname].filter(Boolean).join(' ');
  return name || 'Unnamed person';
}

export function fullName(p: Pick<PersonRow, 'prefix' | 'given' | 'middle' | 'surname' | 'suffix' | 'nickname'>): string {
  const n = [p.prefix, p.given, p.middle, p.surname, p.suffix].filter(Boolean).join(' ');
  return n || p.nickname || 'Unnamed person';
}

export function initials(p: Pick<PersonRow, 'given' | 'surname' | 'nickname'>): string {
  const a = (p.given || p.nickname || '').trim()[0] ?? '';
  const b = (p.surname || '').trim()[0] ?? '';
  return (a + b).toUpperCase() || '?';
}

/** "1921 – 1994", "b. 1973", "d. 1994", "c. 1900 – 1960" */
export function lifeYears(p: Pick<PersonRow, 'birth_date' | 'birth_sort' | 'death_date' | 'death_sort' | 'is_living'>): string {
  const b = yearOf(p.birth_sort);
  const d = yearOf(p.death_sort);
  const about = (txt: string | null) => (txt && /^(c\.|est\.|before|after|between)/.test(txt) ? 'c. ' : '');
  const bs = b ? `${about(p.birth_date)}${b}` : null;
  const ds = d ? `${about(p.death_date)}${d}` : p.death_date ? '?' : null;
  if (bs && ds) return `${bs} – ${ds}`;
  if (bs) return p.is_living ? `b. ${bs}` : `${bs} – ?`;
  if (ds) return `d. ${ds}`;
  return '';
}

export function toLayoutInput(t: TreeData): LayoutInput {
  return {
    people: t.people.map((p) => ({ id: p.id, birthSort: p.birth_sort })),
    partnerships: t.partnerships.map((p) => ({
      id: p.id,
      a: p.a,
      b: p.b,
      ordA: p.ord_a,
      ordB: p.ord_b,
      startSort: p.start_sort,
      ended: !!(p.end_date || p.end_reason),
    })),
    links: t.links.map((l) => ({ id: l.id, parent: l.parent_id, child: l.child_id, kind: l.kind, partnership: l.partnership_id })),
  };
}

const PARENT_WORD: Record<LinkKind, [string, string, string]> = {
  biological: ['Mother', 'Father', 'Parent'],
  adoptive: ['Adoptive mother', 'Adoptive father', 'Adoptive parent'],
  step: ['Stepmother', 'Stepfather', 'Step-parent'],
  foster: ['Foster mother', 'Foster father', 'Foster parent'],
  guardian: ['Guardian', 'Guardian', 'Guardian'],
};
const CHILD_WORD: Record<LinkKind, [string, string, string]> = {
  biological: ['Daughter', 'Son', 'Child'],
  adoptive: ['Adopted daughter', 'Adopted son', 'Adopted child'],
  step: ['Stepdaughter', 'Stepson', 'Stepchild'],
  foster: ['Foster daughter', 'Foster son', 'Foster child'],
  guardian: ['Ward', 'Ward', 'Ward'],
};
const bySex = (w: [string, string, string], s: Sex) => (s === 'female' ? w[0] : s === 'male' ? w[1] : w[2]);

export const KIND_LABEL: Record<LinkKind, string> = {
  biological: 'Biological',
  adoptive: 'Adopted',
  step: 'Step',
  foster: 'Foster',
  guardian: 'Guardian',
};

export function partnerWord(kind: PartnershipKind, s: Sex): string {
  if (kind === 'married') return s === 'female' ? 'Wife' : s === 'male' ? 'Husband' : 'Spouse';
  if (kind === 'engaged') return 'Engaged';
  return 'Partner';
}

export function partnershipSpan(p: PartnershipRow): string {
  const verb = p.kind === 'married' ? 'Married' : p.kind === 'engaged' ? 'Engaged' : 'Together';
  const s = yearOf(p.start_sort);
  const e = p.end_date ? p.end_date.match(/\d{3,4}/)?.[0] : null;
  if (s && e) return `${verb} ${s} – ${e}`;
  if (s) return `${verb} ${s}`;
  if (e) return `${verb} until ${e}`;
  return verb;
}

export interface Relations {
  parents: { person: PersonRow; link: LinkRow; word: string }[];
  partners: { person: PersonRow | null; partnership: PartnershipRow; word: string; children: { person: PersonRow; link: LinkRow; word: string }[] }[];
  otherChildren: { person: PersonRow; link: LinkRow; word: string }[];
  siblings: { person: PersonRow; word: string }[];
}

export function relations(t: TreeData, id: number): Relations {
  const people = new Map(t.people.map((p) => [p.id, p]));
  const parents = t.links
    .filter((l) => l.child_id === id && people.has(l.parent_id))
    .map((l) => ({ person: people.get(l.parent_id)!, link: l, word: bySex(PARENT_WORD[l.kind], people.get(l.parent_id)!.sex) }));
  const childLinks = t.links.filter((l) => l.parent_id === id && people.has(l.child_id));
  const childEntry = (l: LinkRow) => ({ person: people.get(l.child_id)!, link: l, word: bySex(CHILD_WORD[l.kind], people.get(l.child_id)!.sex) });
  const used = new Set<number>();
  const partners = t.partnerships
    .filter((p) => p.a === id || p.b === id)
    .sort((x, y) => ((x.a === id ? x.ord_a : x.ord_b) ?? 0) - ((y.a === id ? y.ord_a : y.ord_b) ?? 0))
    .map((p) => {
      const other = p.a === id ? p.b : p.a;
      const person = other != null ? people.get(other) ?? null : null;
      const children = childLinks.filter((l) => l.partnership_id === p.id).map((l) => {
        used.add(l.id);
        return childEntry(l);
      });
      children.sort((a, b) => (a.person.birth_sort ?? 0) - (b.person.birth_sort ?? 0));
      return { person, partnership: p, word: person ? partnerWord(p.kind, person.sex) : 'Partner', children };
    });
  const otherChildren = childLinks.filter((l) => !used.has(l.id)).map(childEntry);

  // siblings: share a parent (full, half), or a parent's partner's child (step)
  const myBio = new Set(parents.filter((p) => p.link.kind === 'biological').map((p) => p.person.id));
  const myFamily = new Set(parents.filter((p) => p.link.kind === 'biological' || p.link.kind === 'adoptive').map((p) => p.person.id));
  const myParents = new Set(parents.map((p) => p.person.id));
  const sib = new Map<number, string>();
  const rank = (w: string) => ['Sibling', 'Half-sibling', 'Step-sibling', 'Foster sibling'].indexOf(w);
  for (const l of t.links) {
    if (l.child_id === id || !myParents.has(l.parent_id)) continue;
    const theirs = t.links.filter((x) => x.child_id === l.child_id);
    const theirBio = new Set(theirs.filter((x) => x.kind === 'biological').map((x) => x.parent_id));
    const theirFamily = new Set(theirs.filter((x) => x.kind === 'biological' || x.kind === 'adoptive').map((x) => x.parent_id));
    const sharedBio = [...myBio].filter((p) => theirBio.has(p)).length;
    const sharedFamily = [...myFamily].filter((p) => theirFamily.has(p)).length;
    let word: string;
    if (sharedBio === 1 && (myBio.size === 2 || theirBio.size === 2)) word = 'Half-sibling';
    else if (sharedFamily > 0) word = 'Sibling';
    else if (l.kind === 'foster' || parents.some((p) => p.person.id === l.parent_id && p.link.kind === 'foster')) word = 'Foster sibling';
    else word = 'Step-sibling';
    const prev = sib.get(l.child_id);
    if (prev == null || rank(word) < rank(prev)) sib.set(l.child_id, word);
  }
  const partnersOfParents = new Set<number>();
  for (const p of t.partnerships) {
    if (p.a != null && myParents.has(p.a) && p.b != null && !myParents.has(p.b)) partnersOfParents.add(p.b);
    if (p.b != null && myParents.has(p.b) && p.a != null && !myParents.has(p.a)) partnersOfParents.add(p.a);
  }
  for (const l of t.links) {
    if (l.child_id !== id && partnersOfParents.has(l.parent_id) && !sib.has(l.child_id)) sib.set(l.child_id, 'Step-sibling');
  }
  const siblings = [...sib.entries()]
    .filter(([pid]) => people.has(pid))
    .map(([pid, word]) => ({ person: people.get(pid)!, word }))
    .sort((a, b) => (a.person.birth_sort ?? 0) - (b.person.birth_sort ?? 0));
  return { parents, partners, otherChildren, siblings };
}

/** Ancestors and descendants of a person (for highlighting the selected lineage). */
export function lineage(t: TreeData, id: number): Set<number> {
  const out = new Set([id]);
  const up = new Map<number, number[]>();
  const down = new Map<number, number[]>();
  for (const l of t.links) {
    (up.get(l.child_id) ?? up.set(l.child_id, []).get(l.child_id)!).push(l.parent_id);
    (down.get(l.parent_id) ?? down.set(l.parent_id, []).get(l.parent_id)!).push(l.child_id);
  }
  for (const next of [up, down]) {
    const stack = [id];
    while (stack.length) {
      const x = stack.pop()!;
      for (const n of next.get(x) ?? []) if (!out.has(n)) out.add(n), stack.push(n);
    }
  }
  // partners of the person and of every descendant (the other parent of their children)
  const desc = new Set<number>([id]);
  const stack = [id];
  while (stack.length) {
    const x = stack.pop()!;
    for (const n of down.get(x) ?? []) if (!desc.has(n)) desc.add(n), stack.push(n);
  }
  for (const p of t.partnerships) {
    if (p.a != null && desc.has(p.a) && p.b != null) out.add(p.b);
    if (p.b != null && desc.has(p.b) && p.a != null) out.add(p.a);
  }
  return out;
}
