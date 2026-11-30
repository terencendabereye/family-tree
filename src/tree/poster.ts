import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LayoutResult } from '../layout/types';
import type { PersonRow } from '../model';
import { TreeDrawing } from './TreeDrawing';

export type PosterTheme = 'light' | 'dark';
export type Privacy = 'none' | 'details' | 'names';

const THEMES: Record<PosterTheme, Record<string, string>> = {
  light: {
    bg: '#f7f5f1',
    card: '#ffffff',
    border: '#e4dfd8',
    shadow: 'rgba(60,40,20,0.07)',
    text: '#1d2321',
    muted: '#69706c',
    faint: '#8d938f',
    line: '#a3aba6',
    lineStrong: '#6f7a74',
    label: '#f1eee9',
    accent: '#1f7a66',
  },
  dark: {
    bg: '#191b1a',
    card: '#2a2e2c',
    border: '#3a403d',
    shadow: 'rgba(0,0,0,0.3)',
    text: '#eceeed',
    muted: '#a6ada9',
    faint: '#7f8783',
    line: '#66706b',
    lineStrong: '#9aa5a0',
    label: '#343937',
    accent: '#3c9e86',
  },
};

function css(t: Record<string, string>) {
  return `
text{font-family:'Segoe UI',sans-serif}
.hit,.handles{display:none}
.line,.partner{fill:none;stroke:${t.line};stroke-width:1.7;stroke-linejoin:round;stroke-linecap:round}
.partner{stroke:${t.lineStrong};stroke-width:2}
.partner.ended{stroke:${t.line};stroke-dasharray:2 5}
.line.kind-adoptive,.line.kind-step,.line.kind-foster,.line.kind-guardian{stroke-dasharray:6 5}
.line.secondary{stroke-width:1.3;opacity:0.75}
.union{fill:${t.lineStrong};stroke:${t.card};stroke-width:2}
.union.ended{fill:${t.card};stroke:${t.line};stroke-width:1.6}
.kind-label rect{fill:${t.label};stroke:${t.border}}
.kind-label text{font-size:10px;fill:${t.muted};font-weight:600}
.card-bg{fill:${t.card};stroke:${t.border};stroke-width:1}
.card-shadow{fill:${t.shadow}}
.name{font-size:14px;font-weight:600;fill:${t.text}}
.years{font-size:12px;fill:${t.muted}}
.detail{font-size:11px;fill:${t.faint}}
.initials{font-size:16px;font-weight:600;text-anchor:middle}
.portrait-ring{fill:none;stroke-width:1.5;opacity:0.35}
.deceased .portrait-ring{stroke-dasharray:3 3}
.badge rect{fill:${t.accent}}
.badge text{fill:#ffffff;font-size:11px;font-weight:600;text-anchor:middle}
.more{fill:${t.accent};opacity:0.7}
.title{font-size:34px;font-weight:600;fill:${t.text}}
.subtitle{font-size:15px;fill:${t.muted}}
`;
}

/** Hide details (or names) of living people. */
export function applyPrivacy(people: Map<number, PersonRow>, privacy: Privacy): Map<number, PersonRow> {
  if (privacy === 'none') return people;
  const out = new Map<number, PersonRow>();
  for (const [id, p] of people) {
    if (!p.is_living) {
      out.set(id, p);
      continue;
    }
    const hidden: PersonRow = {
      ...p,
      birth_date: null,
      birth_sort: null,
      birth_place: null,
      occupation: null,
      portrait_hash: null,
      portrait_media: null,
    };
    if (privacy === 'names') Object.assign(hidden, { given: 'Private', middle: null, surname: null, nickname: null, birth_surname: null });
    out.set(id, hidden);
  }
  return out;
}

async function toDataUrl(url: string): Promise<string> {
  const r = await fetch(url);
  const b = await r.blob();
  return await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = rej;
    fr.readAsDataURL(b);
  });
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A complete, self-contained SVG of the tree for printing. */
export async function buildPosterSvg(o: {
  layout: LayoutResult;
  people: Map<number, PersonRow>;
  hidden: Map<number, number>;
  more: Set<number>;
  title: string;
  subtitle: string;
  theme: PosterTheme;
  photos: boolean;
  privacy: Privacy;
}): Promise<string> {
  let people = applyPrivacy(o.people, o.privacy);
  if (!o.photos) {
    people = new Map([...people].map(([id, p]) => [id, { ...p, portrait_hash: null }]));
  }
  // photos as data URIs, so the file stands on its own
  const urls = new Set<string>();
  const markup0 = renderToStaticMarkup(
    createElement(TreeDrawing, {
      layout: o.layout,
      people,
      selected: null,
      highlight: null,
      hidden: o.hidden,
      more: new Set<number>(),
      imageHref: (u: string) => (urls.add(u), u),
    }),
  );
  const data = new Map<string, string>();
  await Promise.all([...urls].map(async (u) => data.set(u, await toDataUrl(u).catch(() => ''))));
  const markup = data.size
    ? renderToStaticMarkup(
        createElement(TreeDrawing, {
          layout: o.layout,
          people,
          selected: null,
          highlight: null,
          hidden: o.hidden,
          more: new Set<number>(),
          imageHref: (u: string) => data.get(u) ?? u,
        }),
      )
    : markup0;

  const t = THEMES[o.theme];
  const pad = 70;
  const head = o.title || o.subtitle ? 110 : 0;
  const w = Math.max(o.layout.width + pad * 2, 600);
  const h = o.layout.height + pad * 2 + head;
  const dx = (w - o.layout.width) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${Math.ceil(w)}" height="${Math.ceil(h)}" viewBox="0 0 ${Math.ceil(w)} ${Math.ceil(h)}">
<style>${css(t)}</style>
<rect width="100%" height="100%" fill="${t.bg}"/>
${o.title ? `<text class="title" x="${w / 2}" y="${pad + 18}" text-anchor="middle">${escape(o.title)}</text>` : ''}
${o.subtitle ? `<text class="subtitle" x="${w / 2}" y="${pad + 50}" text-anchor="middle">${escape(o.subtitle)}</text>` : ''}
<g transform="translate(${dx} ${pad + head})">${markup}</g>
</svg>`;
}
