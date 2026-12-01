import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { select } from 'd3-selection';
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import type { LayoutResult } from '../layout/types';
import type { PersonRow } from '../model';
import { TreeDrawing } from './TreeDrawing';

export interface CanvasHandle {
  fit: (animate?: boolean) => void;
  centerOn: (id: number, animate?: boolean) => void;
  zoomBy: (k: number) => void;
}

interface Props {
  layout: LayoutResult;
  people: Map<number, PersonRow>;
  selected: number | null;
  highlight: Set<number> | null;
  hidden: Map<number, number>;
  more: Set<number>;
  onSelect: (id: number | null) => void;
  onOpen: (id: number) => void;
  onExpand: (id: number) => void;
  onContext?: (id: number, at: { clientX: number; clientY: number }) => void;
  /** phone layout: start zoomed in at the top, bigger touch targets */
  narrow?: boolean;
  onAdd?: (relation: 'parent' | 'partner' | 'child' | 'sibling') => void;
  onEditPartnership?: (id: number) => void;
  onEditParents?: (child: number) => void;
  /** the selected person has parents, so a sibling can be added */
  canAddSibling?: boolean;
}

const PAD = 80;
/** room around the drawing for labels and the + handles */
const MARGIN = 60;

/**
 * Pan and zoom move one HTML layer with a CSS transform (the browser composites it without
 * repainting the cards); while a gesture is running the layer is kept as a bitmap and repainted
 * sharp when it ends. Selection and dimming toggle classes directly instead of re-rendering.
 */
export const TreeCanvas = forwardRef<CanvasHandle, Props>(function TreeCanvas(props, ref) {
  const { layout } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const miniView = useRef<SVGRectElement>(null);
  const zoomRef = useRef<ZoomBehavior<HTMLDivElement, unknown> | null>(null);
  const tRef = useRef<ZoomTransform>(zoomIdentity);
  const anim = useRef<number>(0);
  const settle = useRef<number>(0);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const narrowRef = useRef(!!props.narrow);
  narrowRef.current = !!props.narrow;
  // press and hold on a phone = right-click
  const hold = useRef<{ timer: number; x: number; y: number; fired: boolean; open?: () => void } | null>(null);

  const updateMini = (t: ZoomTransform) => {
    const host = hostRef.current;
    const r = miniView.current;
    if (!host || !r) return;
    const [x0, y0] = t.invert([0, 0]);
    const [x1, y1] = t.invert([host.clientWidth, host.clientHeight]);
    r.setAttribute('x', String(x0));
    r.setAttribute('y', String(y0));
    r.setAttribute('width', String(Math.max(1, x1 - x0)));
    r.setAttribute('height', String(Math.max(1, y1 - y0)));
  };

  const apply = (t: ZoomTransform) => {
    tRef.current = t;
    const host = hostRef.current;
    const stage = stageRef.current;
    if (!host || !stage) return;
    stage.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.k})`;
    stage.style.willChange = 'transform';
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => (stage.style.willChange = 'auto'), 180);
    host.style.backgroundSize = `${24 * t.k}px ${24 * t.k}px`;
    host.style.backgroundPosition = `${t.x}px ${t.y}px`;
    const low = t.k < 0.55;
    const min = t.k < 0.25;
    if (host.classList.contains('lod-low') !== low) host.classList.toggle('lod-low', low);
    if (host.classList.contains('lod-min') !== min) host.classList.toggle('lod-min', min);
    updateMini(t);
  };

  useEffect(() => {
    const host = hostRef.current!;
    const z = d3zoom<HTMLDivElement, unknown>()
      .scaleExtent([0.04, 2.5])
      .extent(() => [
        [0, 0],
        [host.clientWidth || 1, host.clientHeight || 1],
      ])
      .filter((e: Event) => {
        const me = e as MouseEvent;
        // left drag pans, the wheel zooms; no double-click zoom
        if (e.type === 'dblclick') return false;
        return (!me.ctrlKey || e.type === 'wheel') && !me.button;
      })
      .on('zoom', (e) => apply(e.transform));
    zoomRef.current = z;
    select(host).call(z);
    select(host).on('dblclick.zoom', null); // double-tap opens a person's family instead
    const onResize = () => updateMini(tRef.current);
    window.addEventListener('resize', onResize);
    return () => {
      select(host).on('.zoom', null);
      window.removeEventListener('resize', onResize);
      clearTimeout(settle.current);
    };
  }, []);

  // selection and lineage highlight: classes only, no re-render of the drawing
  useEffect(() => {
    const root = stageRef.current;
    if (!root) return;
    const hl = props.highlight;
    const sel = props.selected;
    // one class on the root dims everything; only the (few) lit elements get a class of their own
    root.querySelectorAll('.lit, .selected').forEach((el) => el.classList.remove('lit', 'selected'));
    root.classList.toggle('has-highlight', !!hl);
    if (sel != null) root.querySelector(`[data-person="${sel}"]`)?.classList.add('selected');
    if (hl) {
      for (const id of hl) root.querySelector(`[data-person="${id}"]`)?.classList.add('lit');
      root.querySelectorAll<SVGElement>('[data-ids]').forEach((el) => {
        const ids = (el.dataset.ids ?? '').split(',');
        if (ids.every((i) => hl.has(Number(i)))) el.classList.add('lit');
      });
    }
  }, [props.highlight, props.selected, layout, props.people, props.hidden]);

  const animateTo = (target: ZoomTransform, ms = 450) => {
    const host = hostRef.current!;
    const z = zoomRef.current!;
    cancelAnimationFrame(anim.current);
    const from = tRef.current;
    const t0 = performance.now();
    const ease = (x: number) => 1 - Math.pow(1 - x, 3);
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const e = ease(p);
      const k = from.k * Math.pow(target.k / from.k, e);
      z.transform(select(host), zoomIdentity.translate(from.x + (target.x - from.x) * e, from.y + (target.y - from.y) * e).scale(k));
      if (p < 1) anim.current = requestAnimationFrame(tick);
    };
    anim.current = requestAnimationFrame(tick);
  };

  const fitTransform = () => {
    const host = hostRef.current!;
    const L = layoutRef.current;
    const w = host.clientWidth || 800;
    const h = host.clientHeight || 600;
    const k = Math.min(1.1, (w - PAD * 2) / Math.max(1, L.width), (h - PAD * 2) / Math.max(1, L.height));
    // on a phone a whole tree is unreadably small: start readable, at the top, centred
    if (narrowRef.current && k < 0.5) return zoomIdentity.translate((w - L.width * 0.5) / 2, 24).scale(0.5);
    return zoomIdentity.translate((w - L.width * k) / 2, (h - L.height * k) / 2).scale(Math.max(0.04, k));
  };

  useImperativeHandle(ref, () => ({
    fit: (animate = true) => {
      const t = fitTransform();
      if (animate) animateTo(t);
      else zoomRef.current!.transform(select(hostRef.current!), t);
    },
    centerOn: (id, animate = true) => {
      const c = layoutRef.current.byId.get(id);
      const host = hostRef.current!;
      if (!c) return;
      const k = Math.max(tRef.current.k, 0.75);
      const t = zoomIdentity.translate(host.clientWidth / 2 - (c.x + c.w / 2) * k, host.clientHeight / 2 - (c.y + c.h / 2) * k).scale(k);
      if (animate) animateTo(t);
      else zoomRef.current!.transform(select(host), t);
    },
    zoomBy: (f) => {
      const host = hostRef.current!;
      const t = tRef.current;
      const cx = host.clientWidth / 2;
      const cy = host.clientHeight / 2;
      const k = Math.min(2.5, Math.max(0.04, t.k * f));
      animateTo(zoomIdentity.translate(cx - ((cx - t.x) / t.k) * k, cy - ((cy - t.y) / t.k) * k).scale(k), 250);
    },
  }));

  // fit the first time a layout appears
  const fitted = useRef(false);
  useEffect(() => {
    if (!fitted.current && layout.cards.length) {
      fitted.current = true;
      zoomRef.current!.transform(select(hostRef.current!), fitTransform());
    } else apply(tRef.current);
  }, [layout]);

  const personAt = (e: React.MouseEvent) => {
    const el = (e.target as Element).closest('[data-person]');
    return el ? Number(el.getAttribute('data-person')) : null;
  };
  const down = useRef<{ x: number; y: number } | null>(null);

  const mini = useMemo(() => {
    const scale = Math.min(180 / Math.max(1, layout.width), 120 / Math.max(1, layout.height));
    return { scale, w: layout.width * scale, h: layout.height * scale };
  }, [layout]);

  const onMini = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left - 8) / mini.scale;
    const y = (e.clientY - rect.top - 8) / mini.scale;
    const host = hostRef.current!;
    const k = tRef.current.k;
    animateTo(zoomIdentity.translate(host.clientWidth / 2 - x * k, host.clientHeight / 2 - y * k).scale(k), 300);
  };

  const miniCards = useMemo(() => layout.cards.map((c) => <rect key={c.id} x={c.x} y={c.y} width={c.w} height={c.h} rx={14} />), [layout]);
  const sel = props.selected != null ? layout.byId.get(props.selected) : undefined;
  const W = layout.width + MARGIN * 2;
  const H = layout.height + MARGIN * 2;

  return (
    <div className="canvas-wrap">
      <div
        ref={hostRef}
        className="tree-canvas"
        onPointerDown={(e) => {
          down.current = { x: e.clientX, y: e.clientY };
          if (e.pointerType !== 'mouse' && props.onContext) {
            const id = personAt(e);
            const { clientX, clientY } = e;
            if (hold.current) clearTimeout(hold.current.timer);
            hold.current = {
              x: clientX,
              y: clientY,
              fired: false,
              timer: window.setTimeout(() => {
                if (id == null || !hold.current) return;
                hold.current.fired = true;
                navigator.vibrate?.(15);
                // opened once the finger lifts: the click that follows would close it at once
                hold.current.open = () => props.onContext?.(id, { clientX, clientY });
              }, 550),
            };
          }
        }}
        onPointerMove={(e) => {
          const h = hold.current;
          if (h && !h.fired && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8) {
            clearTimeout(h.timer);
            hold.current = null;
          }
        }}
        onPointerUp={() => {
          const h = hold.current;
          if (h && !h.fired) {
            clearTimeout(h.timer);
            hold.current = null;
          } else if (h?.open) {
            // normally the click that follows opens it; in case no click comes:
            const open = h.open;
            h.timer = window.setTimeout(() => {
              if (hold.current?.open === open) {
                hold.current = null;
                open();
              }
            }, 450);
          }
        }}
        onPointerCancel={() => {
          if (hold.current) clearTimeout(hold.current.timer);
          hold.current = null;
        }}
        onClick={(e) => {
          const h = hold.current;
          if (h?.fired) {
            // the click after a press-and-hold: open its menu once this click is over
            // (opened during the click, the menu would take the click as "outside" and close)
            clearTimeout(h.timer);
            hold.current = null;
            if (h.open) setTimeout(h.open, 0);
            return;
          }
          const d = down.current;
          if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return; // that was a drag
          const t = e.target as Element;
          const exp = t.closest('[data-expand]');
          if (exp) return props.onExpand(Number(exp.getAttribute('data-expand')));
          const add = t.closest('[data-add]');
          if (add) return props.onAdd?.(add.getAttribute('data-add') as 'parent');
          const ps = t.closest('[data-partnership]');
          if (ps && !t.closest('[data-person]')) return props.onEditPartnership?.(Number(ps.getAttribute('data-partnership')));
          const cl = t.closest('[data-child-line]');
          if (cl) return props.onEditParents?.(Number(cl.getAttribute('data-child-line')));
          props.onSelect(personAt(e));
        }}
        onDoubleClick={(e) => {
          const id = personAt(e);
          if (id != null) props.onOpen(id);
        }}
        onContextMenu={(e) => {
          const id = personAt(e);
          e.preventDefault();
          if (id != null && props.onContext) props.onContext(id, e);
        }}
      >
        <div ref={stageRef} className="tree-stage">
          <svg className="tree-svg" width={W} height={H} viewBox={`${-MARGIN} ${-MARGIN} ${W} ${H}`} style={{ left: -MARGIN, top: -MARGIN }}>
            <TreeDrawing layout={layout} people={props.people} selected={null} highlight={null} hidden={props.hidden} more={props.more} animate />
            {props.onAdd && props.selected != null && layout.byId.has(props.selected) && (
              <Handles card={layout.byId.get(props.selected)!} sibling={!!props.canAddSibling} big={!!props.narrow} />
            )}
          </svg>
        </div>
      </div>
      {layout.cards.length > 8 && (
        <svg className="minimap" width={mini.w + 16} height={mini.h + 16} onClick={onMini}>
          <g transform={`translate(8 8) scale(${mini.scale})`}>
            {miniCards}
            {sel && <rect x={sel.x} y={sel.y} width={sel.w} height={sel.h} rx={14} className="sel" />}
            <rect ref={miniView} className="view" />
          </g>
        </svg>
      )}
    </div>
  );
});

function Handles({ card, sibling, big }: { card: { x: number; y: number; w: number; h: number }; sibling: boolean; big: boolean }) {
  const r = big ? 20 : 13;
  const o = r + 8;
  const items: { rel: string; x: number; y: number; label: string }[] = [
    { rel: 'parent', x: card.w / 2, y: -o, label: 'Add a parent' },
    { rel: 'child', x: card.w / 2, y: card.h + o, label: 'Add a child' },
    { rel: 'partner', x: card.w + o, y: card.h / 2, label: 'Add a partner' },
  ];
  if (sibling) items.push({ rel: 'sibling', x: -o, y: card.h / 2, label: 'Add a brother or sister' });
  return (
    <g className="handles" style={{ transform: `translate(${card.x}px, ${card.y}px)` }}>
      {items.map((h) => (
        <g key={h.rel} className="handle" transform={`translate(${h.x} ${h.y})`} data-add={h.rel}>
          <title>{h.label}</title>
          <circle r={r} />
          <path d={big ? 'M-8 0H8M0 -8V8' : 'M-5 0H5M0 -5V5'} />
        </g>
      ))}
    </g>
  );
}
