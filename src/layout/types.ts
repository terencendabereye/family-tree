export type LinkKind = 'biological' | 'adoptive' | 'step' | 'foster' | 'guardian';

export interface LPerson {
  id: number;
  /** yyyymmdd sort key; orders siblings */
  birthSort?: number | null;
}

export interface LPartnership {
  id: number;
  a: number | null;
  b: number | null;
  /** order of this partnership among each partner's partnerships (1 = first) */
  ordA?: number | null;
  ordB?: number | null;
  startSort?: number | null;
  ended?: boolean;
}

export interface LLink {
  id: number;
  parent: number;
  child: number;
  kind: LinkKind;
  partnership: number | null;
}

export interface LayoutInput {
  people: LPerson[];
  partnerships: LPartnership[];
  links: LLink[];
}

export interface LayoutOptions {
  cardW: number;
  cardH: number;
  /** horizontal space between two partners (the partnership dot sits in it) */
  partnerGap: number;
  siblingGap: number;
  familyGap: number;
  /** minimum vertical space between rows; grows when many lines share a gap */
  rowGap: number;
  dummyW: number;
  laneStep: number;
  laneBase: number;
}

export interface LayoutCard {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  rank: number;
}

export interface LayoutUnion {
  key: string;
  x: number;
  y: number;
  partnership: number | null;
  kind: 'partnership' | 'pair' | 'single';
  parents: number[];
  ended: boolean;
  childCount: number;
}

export interface LayoutPartnerLine {
  partnership: number;
  a: number;
  b: number;
  d: string;
  ended: boolean;
  adjacent: boolean;
}

export interface LayoutChildLine {
  key: string;
  child: number;
  union: string;
  parents: number[];
  d: string;
  kind: LinkKind;
  secondary: boolean;
  /** where a small kind label ("Adopted") can go, just above the child */
  label: { x: number; y: number };
}

export interface LayoutResult {
  cards: LayoutCard[];
  byId: Map<number, LayoutCard>;
  unions: LayoutUnion[];
  partnerLines: LayoutPartnerLine[];
  childLines: LayoutChildLine[];
  width: number;
  height: number;
  /** for tests and diagnostics */
  rows: number[][];
  ms: number;
}
