import { useEffect, useMemo, useRef, useState } from 'react';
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
  Radio,
  RadioGroup,
  TabList,
  Tab,
  MessageBar,
  MessageBarBody,
} from '@fluentui/react-components';
import { api, type Relation } from '../api';
import type { LinkKind } from '../layout/types';
import { displayName, lifeYears, yearOf, type PartnershipKind, type PersonRow, type Sex, type TreeData } from '../model';
import { CHILD_KINDS, clean, DATE_HINT, LINK_KINDS, PARTNERSHIP_KINDS, PersonPicker, Select, SEXES, type Act } from './common';

export interface AddRequest {
  relation: Relation | 'none';
  anchor: number | null;
}

const TITLE: Record<Relation | 'none', string> = {
  parent: 'Add a parent of',
  partner: 'Add a partner of',
  child: 'Add a child of',
  sibling: 'Add a brother or sister of',
  none: 'Add a person',
};

export function AddRelativeDialog(props: {
  req: AddRequest | null;
  data: TreeData;
  act: Act;
  onClose: () => void;
  onAdded: (id: number) => void;
}) {
  const { req, data } = props;
  const open = req != null;
  const anchor = req?.anchor != null ? data.people.find((p) => p.id === req.anchor) ?? null : null;
  const relation = req?.relation ?? 'none';

  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [given, setGiven] = useState('');
  const [surname, setSurname] = useState('');
  const [sex, setSex] = useState<Sex>('unknown');
  const [birth, setBirth] = useState('');
  const [birthPlace, setBirthPlace] = useState('');
  const [death, setDeath] = useState('');
  const [existing, setExisting] = useState<number | null>(null);
  const [childOf, setChildOf] = useState<string>('0');
  const [kind, setKind] = useState<LinkKind>('biological');
  const [partnerKind, setPartnerKind] = useState<PartnershipKind>('married');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const nameRef = useRef<HTMLInputElement>(null);

  const partnerships = useMemo(() => {
    if (!anchor) return [];
    return data.partnerships
      .filter((p) => p.a === anchor.id || p.b === anchor.id)
      .sort((x, y) => ((x.a === anchor.id ? x.ord_a : x.ord_b) ?? 0) - ((y.a === anchor.id ? y.ord_a : y.ord_b) ?? 0));
  }, [anchor, data]);

  // reset the form whenever the dialog opens for a new request
  useEffect(() => {
    if (!req) return;
    setMode('new');
    setGiven('');
    setBirth('');
    setBirthPlace('');
    setDeath('');
    setExisting(null);
    setError(null);
    setAdded([]);
    setKind('biological');
    setPartnerKind('married');
    const s = anchor?.surname ?? '';
    setSurname(relation === 'child' || relation === 'sibling' ? s : '');
    const opposite = (x: Sex | undefined): Sex => (x === 'male' ? 'female' : x === 'female' ? 'male' : 'unknown');
    if (relation === 'partner') setSex(opposite(anchor?.sex));
    else if (relation === 'parent' && anchor) {
      const known = data.links
        .filter((l) => l.child_id === anchor.id && l.kind === 'biological')
        .map((l) => data.people.find((p) => p.id === l.parent_id)?.sex);
      setSex(known.length === 1 ? opposite(known[0]) : 'unknown');
    } else setSex('unknown');
    const last = partnerships[partnerships.length - 1];
    setChildOf(last ? String(last.id) : '0');
  }, [req]);

  const partnerName = (pid: number) => {
    const p = data.partnerships.find((x) => x.id === pid)!;
    const other = p.a === anchor?.id ? p.b : p.a;
    const op = data.people.find((x) => x.id === other);
    return op ? `With ${displayName(op)}` : 'With an unknown partner';
  };

  // possible duplicates of the new person
  const duplicates = useMemo(() => {
    if (mode !== 'new' || !given.trim()) return [];
    const g = given.trim().toLowerCase();
    const s = surname.trim().toLowerCase();
    const by = birth.match(/\d{4}/)?.[0];
    return data.people
      .filter((p) => (p.given ?? '').toLowerCase() === g && (!s || (p.surname ?? '').toLowerCase() === s || (p.birth_surname ?? '').toLowerCase() === s))
      .filter((p) => !by || !p.birth_sort || Math.abs((yearOf(p.birth_sort) ?? 0) - Number(by)) <= 5)
      .slice(0, 3);
  }, [mode, given, surname, birth, data]);

  const submit = async (again: boolean) => {
    if (!req) return;
    if (mode === 'existing' && existing == null) return setError('Choose a person from the list.');
    setBusy(true);
    setError(null);
    const person = {
      given: clean(given),
      surname: clean(surname),
      sex,
      birth_date: clean(birth),
      birth_place: clean(birthPlace),
      death_date: clean(death),
    };
    try {
      let id: number;
      if (relation === 'none' || !anchor) id = await api.addPerson(person);
      else
        id = await api.addRelative({
          anchor: anchor.id,
          relation,
          person: mode === 'new' ? person : undefined,
          existing: mode === 'existing' ? existing! : undefined,
          childOf: relation === 'child' ? Number(childOf) : undefined,
          kind: relation === 'parent' || relation === 'child' ? kind : undefined,
          partnerKind: relation === 'partner' ? partnerKind : undefined,
        });
      await props.act(async () => undefined);
      setAdded((a) => [...a, given.trim() || 'Unnamed person']);
      if (again) {
        setGiven('');
        setBirth('');
        setBirthPlace('');
        setDeath('');
        setExisting(null);
        nameRef.current?.focus();
      } else {
        props.onAdded(id);
        props.onClose();
      }
    } catch (e) {
      setError(typeof e === 'string' ? e : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exclude = useMemo(() => new Set(anchor ? [anchor.id] : []), [anchor]);

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface className="add-dialog">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const native = e.nativeEvent as SubmitEvent;
            submit((native.submitter as HTMLElement | null)?.dataset.again === '1');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.shiftKey) {
              e.preventDefault();
              submit(true);
            }
          }}
        >
          <DialogBody>
            <DialogTitle>
              {TITLE[relation]} {anchor ? displayName(anchor) : ''}
            </DialogTitle>
            <DialogContent className="form">
              {relation !== 'none' && (
                <TabList size="small" selectedValue={mode} onTabSelect={(_, d) => setMode(d.value as 'new' | 'existing')}>
                  <Tab value="new">New person</Tab>
                  <Tab value="existing">Someone already in the tree</Tab>
                </TabList>
              )}
              {mode === 'new' ? (
                <>
                  <div className="grid2">
                    <Field label="First name(s)">
                      <Input ref={nameRef} value={given} onChange={(_, d) => setGiven(d.value)} autoFocus />
                    </Field>
                    <Field label="Surname">
                      <Input value={surname} onChange={(_, d) => setSurname(d.value)} />
                    </Field>
                  </div>
                  <Field label="Sex">
                    <RadioGroup layout="horizontal" value={sex} onChange={(_, d) => setSex(d.value as Sex)}>
                      {SEXES.map((s) => (
                        <Radio key={s.value} value={s.value} label={s.label} />
                      ))}
                    </RadioGroup>
                  </Field>
                  <div className="grid2">
                    <Field label="Born" hint={DATE_HINT}>
                      <Input value={birth} onChange={(_, d) => setBirth(d.value)} placeholder="e.g. 1950" />
                    </Field>
                    <Field label="Birth place">
                      <Input value={birthPlace} onChange={(_, d) => setBirthPlace(d.value)} list="places" />
                    </Field>
                  </div>
                  <Field label="Died" hint="Leave empty if living or not known">
                    <Input value={death} onChange={(_, d) => setDeath(d.value)} />
                  </Field>
                  {duplicates.length > 0 && (
                    <MessageBar intent="warning">
                      <MessageBarBody>
                        Already in the tree:{' '}
                        {duplicates.map((p: PersonRow) => (
                          <Button
                            key={p.id}
                            size="small"
                            appearance="transparent"
                            onClick={() => {
                              setMode('existing');
                              setExisting(p.id);
                            }}
                            disabled={relation === 'none'}
                          >
                            {displayName(p)} {lifeYears(p)}
                          </Button>
                        ))}
                        {relation !== 'none' && <span className="muted"> (click to link that person instead)</span>}
                      </MessageBarBody>
                    </MessageBar>
                  )}
                </>
              ) : (
                <Field label="Person">
                  <PersonPicker data={data} exclude={exclude} value={existing} onChange={setExisting} autoFocus />
                </Field>
              )}

              {relation === 'child' && partnerships.length > 0 && (
                <Field label="Other parent">
                  <RadioGroup value={childOf} onChange={(_, d) => setChildOf(d.value)}>
                    {partnerships.map((p) => (
                      <Radio key={p.id} value={String(p.id)} label={partnerName(p.id)} />
                    ))}
                    <Radio value="0" label="Not recorded" />
                  </RadioGroup>
                </Field>
              )}
              {(relation === 'parent' || relation === 'child') && (
                <Select
                  label="Relationship"
                  value={kind}
                  options={relation === 'child' ? CHILD_KINDS : LINK_KINDS}
                  onChange={setKind}
                />
              )}
              {relation === 'partner' && <Select label="Relationship" value={partnerKind} options={PARTNERSHIP_KINDS} onChange={setPartnerKind} />}
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
              {added.length > 0 && <div className="muted">Added: {added.join(', ')}</div>}
            </DialogContent>
            <DialogActions>
              <Button onClick={props.onClose}>{added.length ? 'Done' : 'Cancel'}</Button>
              {mode === 'new' && (
                <Button type="submit" data-again="1" disabled={busy} title="Shift+Enter">
                  Add and add another
                </Button>
              )}
              <Button type="submit" appearance="primary" disabled={busy}>
                Add
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
