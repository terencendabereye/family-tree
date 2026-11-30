import { useEffect, useMemo, useRef, useState } from 'react';
import { Input, ToggleButton, Tooltip } from '@fluentui/react-components';
import { ArrowSortDownRegular, ArrowSortUpRegular, SearchRegular, WarningRegular } from '@fluentui/react-icons';
import { api } from './api';
import { displayName, initials, yearOf, type PersonRow, type TreeData } from './model';
import { familyColour } from './tree/text';

type Col = 'name' | 'born' | 'birth_place' | 'died' | 'occupation' | 'parents' | 'children';
type Status = 'all' | 'living' | 'deceased' | 'problems';

const ROW_H = 44;

export function PeopleView(props: { data: TreeData; selected: number | null; onSelect: (id: number) => void; onShowInTree: (id: number) => void }) {
  const { data } = props;
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status>('all');
  const [sort, setSort] = useState<{ col: Col; dir: 1 | -1 }>({ col: 'name', dir: 1 });
  const [problems, setProblems] = useState<Map<number, string[]>>(new Map());
  const [ftsHits, setFtsHits] = useState<Set<number> | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 600 });

  useEffect(() => {
    api.checkData().then((list) => {
      const m = new Map<number, string[]>();
      for (const p of list) m.set(p.person, [...(m.get(p.person) ?? []), p.message]);
      setProblems(m);
    });
  }, [data]);

  // full-text search (biography, places) on top of the name filter
  useEffect(() => {
    const t = q.trim();
    if (t.length < 3) return setFtsHits(null);
    let stale = false;
    const h = setTimeout(() => api.search(t).then((ids) => !stale && setFtsHits(new Set(ids))), 150);
    return () => {
      stale = true;
      clearTimeout(h);
    };
  }, [q]);

  const counts = useMemo(() => {
    const parents = new Map<number, number>();
    const children = new Map<number, number>();
    for (const l of data.links) {
      parents.set(l.child_id, (parents.get(l.child_id) ?? 0) + 1);
      children.set(l.parent_id, (children.get(l.parent_id) ?? 0) + 1);
    }
    return { parents, children };
  }, [data]);

  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    let list = data.people.filter((p) => {
      if (status === 'living' && !p.is_living) return false;
      if (status === 'deceased' && p.is_living) return false;
      if (status === 'problems' && !problems.has(p.id)) return false;
      if (!t) return true;
      const text = [p.given, p.middle, p.surname, p.birth_surname, p.nickname, p.birth_place, p.death_place, p.occupation].join(' ').toLowerCase();
      return text.includes(t) || ftsHits?.has(p.id);
    });
    const key = (p: PersonRow): string | number => {
      switch (sort.col) {
        case 'name':
          return `${p.surname ?? '~'} ${p.given ?? ''}`.toLowerCase();
        case 'born':
          return p.birth_sort ?? (sort.dir > 0 ? 1e9 : -1);
        case 'died':
          return p.death_sort ?? (sort.dir > 0 ? 1e9 : -1);
        case 'birth_place':
          return (p.birth_place ?? '~').toLowerCase();
        case 'occupation':
          return (p.occupation ?? '~').toLowerCase();
        case 'parents':
          return counts.parents.get(p.id) ?? 0;
        case 'children':
          return counts.children.get(p.id) ?? 0;
      }
    };
    list = [...list].sort((a, b) => {
      const x = key(a);
      const y = key(b);
      return (x < y ? -1 : x > y ? 1 : a.id - b.id) * sort.dir;
    });
    return list;
  }, [data, q, status, sort, problems, ftsHits, counts]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const on = () => setScroll({ top: el.scrollTop, height: el.clientHeight });
    on();
    el.addEventListener('scroll', on);
    window.addEventListener('resize', on);
    return () => {
      el.removeEventListener('scroll', on);
      window.removeEventListener('resize', on);
    };
  }, []);

  const first = Math.max(0, Math.floor(scroll.top / ROW_H) - 5);
  const last = Math.min(rows.length, Math.ceil((scroll.top + scroll.height) / ROW_H) + 5);

  const Head = ({ col, label, className }: { col: Col; label: string; className?: string }) => (
    <button className={`th ${className ?? ''}`} onClick={() => setSort((s) => ({ col, dir: s.col === col ? ((-s.dir) as 1 | -1) : 1 }))}>
      {label}
      {sort.col === col && (sort.dir > 0 ? <ArrowSortDownRegular /> : <ArrowSortUpRegular />)}
    </button>
  );

  return (
    <div className="people">
      <div className="people-bar">
        <Input contentBefore={<SearchRegular />} placeholder="Filter by name, place, occupation or story" value={q} onChange={(_, d) => setQ(d.value)} className="people-filter" />
        {(['all', 'living', 'deceased'] as Status[]).map((s) => (
          <ToggleButton key={s} size="small" checked={status === s} onClick={() => setStatus(s)} appearance={status === s ? 'primary' : 'subtle'}>
            {s[0].toUpperCase() + s.slice(1)}
          </ToggleButton>
        ))}
        <Tooltip content="Dates that look wrong, such as a child born before a parent" relationship="description">
          <ToggleButton size="small" icon={<WarningRegular />} checked={status === 'problems'} onClick={() => setStatus('problems')} appearance={status === 'problems' ? 'primary' : 'subtle'}>
            Check data ({problems.size})
          </ToggleButton>
        </Tooltip>
        <span className="grow" />
        <span className="muted">
          {rows.length} of {data.people.length}
        </span>
      </div>
      <div className="table" role="table">
        <div className="tr head" role="row">
          <Head col="name" label="Name" className="c-name" />
          <Head col="born" label="Born" />
          <Head col="birth_place" label="Birth place" />
          <Head col="died" label="Died" />
          <Head col="occupation" label="Occupation" />
          <Head col="parents" label="Parents" className="c-num" />
          <Head col="children" label="Children" className="c-num" />
        </div>
        <div className="tbody" ref={scroller}>
          <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
            {rows.slice(first, last).map((p, i) => {
              const [bg, fg] = familyColour(p.birth_surname || p.surname);
              const probs = problems.get(p.id);
              return (
                <div
                  key={p.id}
                  role="row"
                  className={`tr${props.selected === p.id ? ' sel' : ''}`}
                  style={{ top: (first + i) * ROW_H }}
                  onClick={() => props.onSelect(p.id)}
                  onDoubleClick={() => props.onShowInTree(p.id)}
                  data-person-row={p.id}
                >
                  <span className="td c-name">
                    <span className="rel-dot" style={{ background: bg, color: fg }}>
                      {initials(p)}
                    </span>
                    <span className="ellipsis">
                      {displayName(p)}
                      {p.birth_surname && p.birth_surname !== p.surname && <span className="muted"> (born {p.birth_surname})</span>}
                    </span>
                    {probs && (
                      <Tooltip content={probs.join(' ')} relationship="description">
                        <WarningRegular className="warn" />
                      </Tooltip>
                    )}
                  </span>
                  <span className="td">{p.birth_date ?? ''}</span>
                  <span className="td ellipsis">{p.birth_place ?? ''}</span>
                  <span className="td">{p.death_date ?? (p.is_living ? <span className="muted">living</span> : yearOf(p.death_sort) ?? '')}</span>
                  <span className="td ellipsis">{p.occupation ?? ''}</span>
                  <span className="td c-num">{counts.parents.get(p.id) ?? 0}</span>
                  <span className="td c-num">{counts.children.get(p.id) ?? 0}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
