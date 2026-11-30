import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Textarea,
  Tooltip,
} from '@fluentui/react-components';
import { DeleteRegular } from '@fluentui/react-icons';
import { api } from '../api';
import type { LinkKind } from '../layout/types';
import { displayName, type PartnershipKind, type TreeData } from '../model';
import { clean, DATE_HINT, END_REASONS, LINK_KINDS, PARTNERSHIP_KINDS, PersonPicker, Select, useSticky, type Act } from './common';

/** Edit a partnership: kind, dates, how it ended, an unknown partner, or remove it. */
export function PartnershipDialog(props: { id: number | null; data: TreeData; act: Act; onClose: () => void }) {
  const stickyId = useSticky(props.id);
  const p = props.data.partnerships.find((x) => x.id === stickyId);
  const [kind, setKind] = useState<PartnershipKind>('married');
  const [start, setStart] = useState('');
  const [place, setPlace] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!p) return;
    setKind(p.kind);
    setStart(p.start_date ?? '');
    setPlace(p.start_place ?? '');
    setEnd(p.end_date ?? '');
    setReason(p.end_reason ?? '');
    setNotes(p.notes ?? '');
    setA(p.a);
    setB(p.b);
    setConfirmDelete(false);
  }, [props.id]);

  if (!p) return null;
  const name = (id: number | null) => (id != null ? displayName(props.data.people.find((x) => x.id === id)) : 'Unknown partner');
  const children = props.data.links.filter((l) => l.partnership_id === p.id).map((l) => l.child_id);
  const childCount = new Set(children).size;

  const save = async () => {
    const ok = await props.act(() =>
      api.updatePartnership(p.id, {
        kind,
        start_date: clean(start),
        start_place: clean(place),
        end_date: clean(end),
        end_reason: reason || (clean(end) ? 'other' : null),
        notes: clean(notes),
        a,
        b,
      }).then(() => true),
    );
    if (ok) props.onClose();
  };

  return (
    <Dialog open={props.id != null} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <DialogBody>
            <DialogTitle>
              {name(p.a)} and {name(p.b)}
            </DialogTitle>
            <DialogContent className="form">
              {(p.a == null || p.b == null) && (
                <Field label="Partner" hint="One partner is not recorded. Choose them if they are in the tree.">
                  <PersonPicker
                    data={props.data}
                    exclude={new Set([p.a, p.b].filter((x): x is number => x != null))}
                    value={p.a == null ? a : b}
                    onChange={(v) => (p.a == null ? setA(v) : setB(v))}
                  />
                </Field>
              )}
              <Select label="Relationship" value={kind} options={PARTNERSHIP_KINDS} onChange={setKind} />
              <div className="grid2">
                <Field label="From" hint={DATE_HINT}>
                  <Input value={start} onChange={(_, d) => setStart(d.value)} autoFocus />
                </Field>
                <Field label="Place">
                  <Input value={place} onChange={(_, d) => setPlace(d.value)} list="places" />
                </Field>
              </div>
              <div className="grid2">
                <Select label="Status" value={reason} options={END_REASONS} onChange={setReason} />
                <Field label="Until">
                  <Input value={end} onChange={(_, d) => setEnd(d.value)} disabled={!reason} />
                </Field>
              </div>
              <Field label="Notes">
                <Textarea value={notes} onChange={(_, d) => setNotes(d.value)} resize="vertical" />
              </Field>
              {confirmDelete && (
                <div className="confirm">
                  Remove this partnership? {childCount > 0 ? `Their ${childCount} child${childCount > 1 ? 'ren keep' : ' keeps'} both parents.` : ''} You can undo this.
                  <Button
                    appearance="primary"
                    size="small"
                    onClick={async () => {
                      await props.act(() => api.deletePartnership(p.id));
                      props.onClose();
                    }}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </DialogContent>
            <DialogActions fluid>
              <Button appearance="subtle" icon={<DeleteRegular />} onClick={() => setConfirmDelete(true)} className="left">
                Remove partnership
              </Button>
              <Button onClick={props.onClose}>Cancel</Button>
              <Button type="submit" appearance="primary">
                Save
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

/** A child's parents: change the kind of each link, which partnership it belongs to, remove it, or add one. */
export function ParentsDialog(props: { child: number | null; data: TreeData; act: Act; onClose: () => void; onAddParent: (child: number) => void }) {
  const { data } = props;
  const childId = useSticky(props.child);
  const child = data.people.find((p) => p.id === childId);
  const links = useMemo(() => data.links.filter((l) => l.child_id === childId), [data, childId]);
  const [newParent, setNewParent] = useState<number | null>(null);
  const [newKind, setNewKind] = useState<LinkKind>('step');
  useEffect(() => setNewParent(null), [props.child]);
  if (!child) return null;

  const partnershipOptions = (parent: number) => [
    { value: '0', label: 'No partner recorded' },
    ...data.partnerships
      .filter((p) => p.a === parent || p.b === parent)
      .map((p) => {
        const other = p.a === parent ? p.b : p.a;
        return { value: String(p.id), label: `With ${other != null ? displayName(data.people.find((x) => x.id === other)) : 'an unknown partner'}` };
      }),
  ];

  return (
    <Dialog open={props.child != null} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface className="wide-dialog">
        <DialogBody>
          <DialogTitle>Parents of {displayName(child)}</DialogTitle>
          <DialogContent className="form">
            {links.length === 0 && <p className="muted">No parents recorded.</p>}
            {links.map((l) => {
              const parent = data.people.find((p) => p.id === l.parent_id);
              return (
                <div key={l.id} className="link-row">
                  <div className="link-name">{displayName(parent)}</div>
                  <Select
                    value={l.kind}
                    options={LINK_KINDS}
                    onChange={(kind) => props.act(() => api.updateParentLink(l.id, { kind }))}
                    className="link-kind"
                  />
                  <Select
                    value={String(l.partnership_id ?? 0)}
                    options={partnershipOptions(l.parent_id)}
                    onChange={(v) => props.act(() => api.updateParentLink(l.id, { partnership_id: v === '0' ? null : Number(v) }))}
                    className="link-partner"
                  />
                  <Tooltip content="Remove this parent" relationship="label">
                    <Button appearance="subtle" icon={<DeleteRegular />} onClick={() => props.act(() => api.deleteParentLink(l.id))} />
                  </Tooltip>
                </div>
              );
            })}
            <div className="link-row add">
              <PersonPicker
                data={data}
                exclude={new Set([child.id, ...links.map((l) => l.parent_id)])}
                value={newParent}
                onChange={setNewParent}
                placeholder="Add someone in the tree as a parent"
              />
              <Select value={newKind} options={LINK_KINDS} onChange={setNewKind} className="link-kind" />
              <Button
                disabled={newParent == null}
                onClick={async () => {
                  await props.act(() => api.addParentLink(newParent!, child.id, newKind, null));
                  setNewParent(null);
                }}
              >
                Add
              </Button>
            </div>
          </DialogContent>
          <DialogActions fluid>
            <Button className="left" onClick={() => props.onAddParent(child.id)}>
              New parent…
            </Button>
            <Button appearance="primary" onClick={props.onClose}>
              Done
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
