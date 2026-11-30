/**
 * The tree as plain SVG: cards, partnership lines and parent-child lines. Used on screen and
 * (later) for poster export, so it must not depend on anything but its props and CSS variables.
 */
import { memo } from 'react';
import type { LayoutResult } from '../layout/types';
import { displayName, initials, KIND_LABEL, lifeYears, type PersonRow } from '../model';
import { familyColour, fit, FONT_FAMILY } from './text';
import { portraitOf } from '../media';

export interface DrawingProps {
  layout: LayoutResult;
  people: Map<number, PersonRow>;
  selected: number | null;
  /** when set, everyone else is dimmed */
  highlight: Set<number> | null;
  hidden: Map<number, number>;
  more: Set<number>;
  /** export: turn photo URLs into embedded data (poster export) */
  imageHref?: (url: string) => string;
  animate?: boolean;
}

const NAME_FONT = `600 14px ${FONT_FAMILY}`;
const SMALL_FONT = `400 12px ${FONT_FAMILY}`;
const TINY_FONT = `400 11px ${FONT_FAMILY}`;

export const TreeDrawing = memo(function TreeDrawing(props: DrawingProps) {
  const { layout, people, selected, highlight, hidden, more, animate, imageHref } = props;
  const dim = (ids: number[]) => (highlight ? !ids.every((i) => highlight.has(i)) : false);
  const move = (x: number, y: number) => (animate ? { transform: `translate(${x}px, ${y}px)` } : undefined);
  const pathStyle = (d: string) => (animate ? { d: `path("${d}")` } : undefined);

  return (
    <g className="drawing">
      <g className="child-lines">
        {layout.childLines.map((l) => (
          <path
            key={l.key}
            d={animate ? undefined : l.d}
            style={pathStyle(l.d)}
            className={`line kind-${l.kind}${l.secondary ? ' secondary' : ''}${dim([l.child, ...l.parents]) ? ' dim' : ''}`}
            data-child={l.child}
            data-union={l.union}
            data-ids={[l.child, ...l.parents].join(',')}
          />
        ))}
      </g>
      <g className="hits">
        {layout.childLines.map((l) => (
          <path key={l.key} d={animate ? undefined : l.d} style={pathStyle(l.d)} className="hit" data-child-line={l.child}>
            <title>Click to change the parents</title>
          </path>
        ))}
        {layout.partnerLines.map((l) => (
          <path key={l.partnership} d={animate ? undefined : l.d} style={pathStyle(l.d)} className="hit" data-partnership={l.partnership}>
            <title>Click to edit this partnership</title>
          </path>
        ))}
      </g>
      <g className="partner-lines">
        {layout.partnerLines.map((l) => (
          <path
            key={l.partnership}
            d={animate ? undefined : l.d}
            style={pathStyle(l.d)}
            className={`partner${l.ended ? ' ended' : ''}${dim([l.a, l.b]) ? ' dim' : ''}`}
            data-partnership={l.partnership}
            data-ids={`${l.a},${l.b}`}
          />
        ))}
      </g>
      <g className="unions">
        {layout.unions
          .filter((u) => u.childCount > 0 || u.kind === 'partnership')
          .filter((u) => !(u.kind === 'single' && u.childCount === 0) && !(u.kind === 'partnership' && u.parents.length < 2 && u.childCount === 0))
          .map((u) => (
            <circle
              key={u.key}
              cx={animate ? undefined : u.x}
              cy={animate ? undefined : u.y}
              style={animate ? { transform: `translate(${u.x}px, ${u.y}px)` } : undefined}
              r={u.kind === 'single' || (u.kind === 'partnership' && u.parents.length < 2) ? 0 : 4.5}
              className={`union${u.ended ? ' ended' : ''}${dim(u.parents) ? ' dim' : ''}`}
              data-ids={u.parents.join(',')}
              data-partnership={u.partnership ?? undefined}
            />
          ))}
      </g>
      <g className="labels">
        {layout.childLines
          .filter((l) => l.kind !== 'biological')
          .map((l) => (
            <g key={l.key} className={`kind-label${dim([l.child, ...l.parents]) ? ' dim' : ''}`} data-ids={[l.child, ...l.parents].join(',')} transform={`translate(${l.label.x + 6} ${l.label.y})`}>
              <rect x={0} y={-8} width={KIND_LABEL[l.kind].length * 6 + 12} height={16} rx={8} />
              <text x={6} y={4}>
                {KIND_LABEL[l.kind]}
              </text>
            </g>
          ))}
      </g>
      <g className="cards">
        {layout.cards.map((c) => {
          const p = people.get(c.id);
          if (!p) return null;
          const [bg, fg] = familyColour(p.birth_surname || p.surname);
          const years = lifeYears(p);
          const line3 = p.occupation || p.birth_place || '';
          const textW = c.w - 82;
          const portrait = portraitOf(p);
          const cls = ['card', p.is_living ? 'living' : 'deceased', selected === c.id ? 'selected' : '', highlight && !highlight.has(c.id) ? 'dim' : ''];
          return (
            <g
              key={c.id}
              className={cls.filter(Boolean).join(' ')}
              transform={animate ? undefined : `translate(${c.x} ${c.y})`}
              style={move(c.x, c.y)}
              data-person={c.id}
            >
              <rect className="card-shadow" x={0} y={2} width={c.w} height={c.h} rx={14} />
              <rect className="card-bg" width={c.w} height={c.h} rx={14} />
              <g className="portrait" transform={`translate(40 ${c.h / 2})`}>
                {portrait ? (
                  <>
                    <mask id={`pm${c.id}`}>
                      <circle r={26} fill="#fff" />
                    </mask>
                    <g mask={`url(#pm${c.id})`}>
                      <circle r={26} fill={bg} />
                      <svg x={-26} y={-26} width={52} height={52} viewBox={`${portrait.box.x} ${portrait.box.y} ${portrait.box.side} ${portrait.box.side}`}>
                        <image href={imageHref ? imageHref(portrait.url) : portrait.url} width={portrait.w} height={portrait.h} />
                      </svg>
                    </g>
                  </>
                ) : (
                  <>
                    <circle r={26} fill={bg} />
                    <text className="initials" fill={fg} y={6}>
                      {initials(p)}
                    </text>
                  </>
                )}
                <circle className="portrait-ring" r={26} stroke={fg} />
              </g>
              <text className="name" x={78} y={line3 ? 30 : years ? 36 : 45}>
                {fit(displayName(p), NAME_FONT, textW)}
              </text>
              {years && (
                <text className="years" x={78} y={line3 ? 48 : 55}>
                  {fit(years, SMALL_FONT, textW)}
                </text>
              )}
              {line3 && (
                <text className="detail" x={78} y={64}>
                  {fit(line3, TINY_FONT, textW)}
                </text>
              )}
              {hidden.has(c.id) && (
                <g className="badge" transform={`translate(${c.w / 2} ${c.h})`} data-expand={c.id}>
                  <rect x={-22} y={-9} width={44} height={18} rx={9} />
                  <text y={4}>+{hidden.get(c.id)}</text>
                </g>
              )}
              {more.has(c.id) && !hidden.has(c.id) && <circle className="more" cx={c.w - 12} cy={12} r={3.5} />}
            </g>
          );
        })}
      </g>
    </g>
  );
});
