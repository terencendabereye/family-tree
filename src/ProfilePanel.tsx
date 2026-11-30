import { useEffect, useState } from 'react';
import { Button, Spinner, Tooltip } from '@fluentui/react-components';
import { DismissRegular, PeopleCommunityRegular, EditRegular, CheckmarkRegular, DeleteRegular } from '@fluentui/react-icons';
import type { Relation } from './api';
import type { Act } from './edit/common';
import { PersonEditor } from './edit/PersonEditor';
import { PhotoStrip, Portrait } from './photos/Photos';
import Markdown from 'react-markdown';
import { api, errorText } from './api';
import { displayName, fullName, lifeYears, partnershipSpan, relations, type PersonDetail, type PersonRow, type TreeData } from './model';

interface Props {
  data: TreeData;
  id: number;
  onSelect: (id: number) => void;
  onFocus: (id: number) => void;
  onClose: () => void;
  act: Act;
  editing: boolean;
  setEditing: (v: boolean) => void;
  onAdd: (relation: Relation) => void;
  onEditParents: () => void;
  onEditPartnership: (id: number) => void;
  onDelete: () => void;
  onOpenMedia: (id: number, list: number[]) => void;
  onError: (e: string) => void;
  canEdit?: boolean;
}

export function ProfilePanel({ data, id, onSelect, onFocus, onClose, act, editing, setEditing, onAdd, onEditParents, onEditPartnership, onDelete, onOpenMedia, onError, canEdit = true }: Props) {
  const [detail, setDetail] = useState<PersonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const card = data.people.find((p) => p.id === id);

  useEffect(() => {
    let stale = false;
    setError(null);
    api
      .personDetail(id)
      .then((d) => !stale && setDetail(d))
      .catch((e) => !stale && setError(errorText(e)));
    return () => {
      stale = true;
    };
  }, [id, data]);

  if (!card) return null;
  const rel = relations(data, id);
  const p = detail?.person.id === id ? detail.person : null;

  const facts: [string, string | null | undefined][] = [
    ['Born', join(card.birth_date, card.birth_place)],
    ['Baptised', p && join(p.baptism_date, p.baptism_place)],
    ['Died', join(card.death_date, card.death_place)],
    ['Cause of death', p?.cause_of_death],
    ['Buried', p && join(p.burial_date, p.burial_place)],
    ['Occupation', card.occupation],
    ['Also known as', card.nickname && card.given ? card.nickname : null],
    ['Birth surname', card.birth_surname && card.birth_surname !== card.surname ? card.birth_surname : null],
  ];

  return (
    <aside className="profile" aria-label="Profile">
      <div className="profile-head">
        <Portrait p={card} size={64} />
        <div className="profile-title">
          <h2>{fullName(card)}</h2>
          <div className="muted">{lifeYears(card) || (card.is_living ? 'Living' : '')}</div>
        </div>
        <div className="profile-actions">
          {canEdit && <Tooltip content={editing ? 'Done editing' : 'Edit details'} relationship="label">
            <Button appearance={editing ? 'primary' : 'subtle'} icon={editing ? <CheckmarkRegular /> : <EditRegular />} onClick={() => setEditing(!editing)} />
          </Tooltip>}
          <Tooltip content="Show this person's family" relationship="label">
            <Button appearance="subtle" icon={<PeopleCommunityRegular />} onClick={() => onFocus(id)} />
          </Tooltip>
          <Tooltip content="Close" relationship="label">
            <Button appearance="subtle" icon={<DismissRegular />} onClick={onClose} />
          </Tooltip>
        </div>
      </div>

      <div className="profile-body">
        {error && <div className="error">{error}</div>}
        {editing && canEdit && detail?.person.id === id && (
          <>
            <PersonEditor detail={detail} act={act} />
            <div className="danger-zone">
              <Button appearance="subtle" icon={<DeleteRegular />} onClick={onDelete}>
                Delete {displayName(card)}…
              </Button>
            </div>
          </>
        )}
        {!(editing && canEdit) && (
        <>
        {card.summary && <p className="summary">{card.summary}</p>}
        <dl className="facts">
          {facts
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>

        <section>
          <h3>Family</h3>
          {canEdit && <div className="add-row">
            {(['parent', 'partner', 'child', 'sibling'] as Relation[]).map((r) => (
              <Button key={r} size="small" appearance="secondary" onClick={() => onAdd(r)} disabled={r === 'sibling' && !rel.parents.length} title={r === 'sibling' && !rel.parents.length ? 'Add a parent first' : undefined}>
                + {r === 'sibling' ? 'Sibling' : r[0].toUpperCase() + r.slice(1)}
              </Button>
            ))}
          </div>}
          <Group title="Parents" items={rel.parents.map((r) => ({ person: r.person, word: r.word }))} onSelect={onSelect} />
          {canEdit && rel.parents.length > 0 && (
            <Button size="small" appearance="transparent" onClick={onEditParents} className="inline-link">
              Change parents…
            </Button>
          )}
          {rel.partners.map((r) => (
            <div key={r.partnership.id} className="partner-group">
              <div className="partner-line">
                <Rel person={r.person} word={r.word} extra={partnershipSpan(r.partnership)} onSelect={onSelect} />
                {canEdit && (
                  <Tooltip content="Edit this partnership" relationship="label">
                    <Button size="small" appearance="subtle" icon={<EditRegular />} onClick={() => onEditPartnership(r.partnership.id)} />
                  </Tooltip>
                )}
              </div>
              {r.children.length > 0 && (
                <div className="children">
                  {r.children.map((c) => (
                    <Rel key={c.link.id} person={c.person} word={c.word} onSelect={onSelect} small />
                  ))}
                </div>
              )}
            </div>
          ))}
          <Group title={rel.partners.length ? 'Other children' : 'Children'} items={rel.otherChildren} onSelect={onSelect} />
          <Group title="Siblings" items={rel.siblings} onSelect={onSelect} />
          {!rel.parents.length && !rel.partners.length && !rel.otherChildren.length && <p className="muted">No relatives recorded yet.</p>}
        </section>

        {detail && detail.person.id === id && (
          <PhotoStrip person={card} media={detail.media} act={act} onOpen={(mid) => onOpenMedia(mid, detail.media.map((m) => m.id))} onError={onError} canEdit={canEdit} />
        )}
        {p?.biography && (
          <section>
            <h3>Biography</h3>
            <div className="bio">
              <Markdown>{p.biography}</Markdown>
            </div>
          </section>
        )}
        {detail && detail.events.length > 0 && (
          <section>
            <h3>Life events</h3>
            {detail.events.map((e) => (
              <div key={e.id} className="event">
                <strong>{e.title || e.kind}</strong> <span className="muted">{join(e.date, e.place)}</span>
                {e.description && <div>{e.description}</div>}
              </div>
            ))}
          </section>
        )}
        </>
        )}
        {!detail && !error && <Spinner size="tiny" />}
      </div>
    </aside>
  );
}

function join(...parts: (string | null | undefined)[]) {
  const s = parts.filter(Boolean).join(', ');
  return s || null;
}

function Group({ title, items, onSelect }: { title: string; items: { person: PersonRow; word: string }[]; onSelect: (id: number) => void }) {
  if (!items.length) return null;
  return (
    <div className="rel-group">
      <div className="rel-title">{title}</div>
      {items.map((r) => (
        <Rel key={r.person.id} person={r.person} word={r.word} onSelect={onSelect} />
      ))}
    </div>
  );
}

function Rel({ person, word, extra, onSelect, small }: { person: PersonRow | null; word: string; extra?: string; onSelect: (id: number) => void; small?: boolean }) {
  if (!person)
    return (
      <div className={`rel${small ? ' small' : ''}`}>
        <span className="rel-dot unknown">?</span>
        <span className="rel-name">Unknown {word.toLowerCase()}</span>
        {extra && <span className="muted"> · {extra}</span>}
      </div>
    );
  return (
    <button className={`rel${small ? ' small' : ''}`} onClick={() => onSelect(person.id)}>
      <Portrait p={person} size={small ? 24 : 30} />
      <span className="rel-text">
        <span className="rel-name">{displayName(person)}</span>
        <span className="muted">
          {word}
          {lifeYears(person) ? ` · ${lifeYears(person)}` : ''}
          {extra ? ` · ${extra}` : ''}
        </span>
      </span>
    </button>
  );
}
