import { useEffect, useRef, useState } from 'react';
import { Button, Field, Input, Tab, TabList, Textarea, Tooltip, Radio, RadioGroup } from '@fluentui/react-components';
import { AddRegular, DeleteRegular, TextBoldRegular, TextItalicRegular, TextBulletListLtrRegular, TextHeader2Regular, EyeRegular, EditRegular } from '@fluentui/react-icons';
import Markdown from 'react-markdown';
import { api, type Row } from '../api';
import type { PersonDetail, Sex } from '../model';
import { clean, DATE_HINT, Select, SEXES, type Act } from './common';

type Tab = 'details' | 'story' | 'events' | 'names' | 'more';

/** A text field that saves itself when it loses focus. */
export function AutoField(props: {
  label: string;
  value: string | null | undefined;
  onSave: (v: string | null) => Promise<unknown>;
  hint?: string;
  multiline?: boolean;
  list?: string;
  placeholder?: string;
  className?: string;
}) {
  const [v, setV] = useState(props.value ?? '');
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setV(props.value ?? '');
  }, [props.value]);
  const commit = () => {
    focused.current = false;
    if ((clean(v) ?? '') !== (props.value ?? '')) props.onSave(clean(v));
  };
  const common = {
    value: v,
    onFocus: () => (focused.current = true),
    onBlur: commit,
    placeholder: props.placeholder,
  };
  return (
    <Field label={props.label} hint={props.hint} className={props.className}>
      {props.multiline ? (
        <Textarea {...common} onChange={(_, d) => setV(d.value)} resize="vertical" />
      ) : (
        <Input
          {...common}
          list={props.list}
          onChange={(_, d) => setV(d.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      )}
    </Field>
  );
}

export function PersonEditor({ detail, act }: { detail: PersonDetail; act: Act }) {
  const p = detail.person;
  const [tab, setTab] = useState<Tab>('details');
  const save = (field: string) => (value: unknown) => act(() => api.updatePerson(p.id, { [field]: value }));

  return (
    <div className="editor">
      <TabList size="small" selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as Tab)} className="editor-tabs">
        <Tab value="details">Details</Tab>
        <Tab value="story">Story</Tab>
        <Tab value="events">Events</Tab>
        <Tab value="names">Names</Tab>
        <Tab value="more">More</Tab>
      </TabList>
      {tab === 'details' && (
        <div className="form">
          <div className="grid2">
            <AutoField label="First name(s)" value={p.given} onSave={save('given')} />
            <AutoField label="Middle name(s)" value={p.middle} onSave={save('middle')} />
          </div>
          <div className="grid2">
            <AutoField label="Surname" value={p.surname} onSave={save('surname')} />
            <AutoField label="Surname at birth" value={p.birth_surname} onSave={save('birth_surname')} hint="If different" />
          </div>
          <div className="grid3">
            <AutoField label="Title" value={p.prefix} onSave={save('prefix')} placeholder="Dr, Rev" />
            <AutoField label="Suffix" value={p.suffix} onSave={save('suffix')} placeholder="Jr, II" />
            <AutoField label="Known as" value={p.nickname} onSave={save('nickname')} />
          </div>
          <Field label="Sex">
            <RadioGroup layout="horizontal" value={p.sex} onChange={(_, d) => save('sex')(d.value as Sex)}>
              {SEXES.map((s) => (
                <Radio key={s.value} value={s.value} label={s.label} />
              ))}
            </RadioGroup>
          </Field>
          <div className="grid2">
            <AutoField label="Born" value={p.birth_date} onSave={save('birth_date')} hint={DATE_HINT} />
            <AutoField label="Birth place" value={p.birth_place} onSave={save('birth_place')} list="places" />
          </div>
          <div className="grid2">
            <AutoField label="Baptised / named" value={p.baptism_date} onSave={save('baptism_date')} />
            <AutoField label="Place" value={p.baptism_place} onSave={save('baptism_place')} list="places" />
          </div>
          <Select
            label="Living?"
            value={p.living}
            options={[
              { value: 'auto', label: 'Work it out from the dates' },
              { value: 'yes', label: 'Living' },
              { value: 'no', label: 'Deceased' },
            ]}
            onChange={(v) => save('living')(v)}
          />
          <div className="grid2">
            <AutoField label="Died" value={p.death_date} onSave={save('death_date')} />
            <AutoField label="Place of death" value={p.death_place} onSave={save('death_place')} list="places" />
          </div>
          <AutoField label="Cause of death" value={p.cause_of_death} onSave={save('cause_of_death')} />
          <div className="grid2">
            <AutoField label="Buried" value={p.burial_date} onSave={save('burial_date')} />
            <AutoField label="Burial place" value={p.burial_place} onSave={save('burial_place')} list="places" />
          </div>
          <AutoField label="Occupation" value={p.occupation} onSave={save('occupation')} />
          <AutoField label="In one line" value={p.summary} onSave={save('summary')} hint="Shown at the top of the profile" />
        </div>
      )}
      {tab === 'story' && <Biography value={p.biography} notes={p.notes} onSave={save} />}
      {tab === 'events' && <Events detail={detail} act={act} />}
      {tab === 'names' && <NamesAndContacts detail={detail} act={act} />}
      {tab === 'more' && <CustomFields detail={detail} act={act} />}
    </div>
  );
}

function Biography({ value, notes, onSave }: { value: string | null; notes: string | null; onSave: (f: string) => (v: unknown) => Promise<unknown> }) {
  const [text, setText] = useState(value ?? '');
  const [preview, setPreview] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(value ?? '');
  }, [value]);
  const wrap = (before: string, after = before, line = false) => {
    const el = ref.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e } = el;
    let next: string;
    if (line) {
      const lineStart = text.lastIndexOf('\n', s - 1) + 1;
      next = text.slice(0, lineStart) + before + text.slice(lineStart);
    } else next = text.slice(0, s) + before + text.slice(s, e) + after + text.slice(e);
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(s + before.length, e + before.length);
    });
  };
  const commit = () => {
    focused.current = false;
    if ((clean(text) ?? '') !== (value ?? '')) onSave('biography')(clean(text));
  };
  return (
    <div className="form">
      <div className="md-toolbar">
        <Tooltip content="Bold" relationship="label">
          <Button size="small" appearance="subtle" icon={<TextBoldRegular />} onClick={() => wrap('**')} disabled={preview} />
        </Tooltip>
        <Tooltip content="Italic" relationship="label">
          <Button size="small" appearance="subtle" icon={<TextItalicRegular />} onClick={() => wrap('*')} disabled={preview} />
        </Tooltip>
        <Tooltip content="Heading" relationship="label">
          <Button size="small" appearance="subtle" icon={<TextHeader2Regular />} onClick={() => wrap('## ', '', true)} disabled={preview} />
        </Tooltip>
        <Tooltip content="List" relationship="label">
          <Button size="small" appearance="subtle" icon={<TextBulletListLtrRegular />} onClick={() => wrap('- ', '', true)} disabled={preview} />
        </Tooltip>
        <span className="grow" />
        <Button size="small" appearance="subtle" icon={preview ? <EditRegular /> : <EyeRegular />} onClick={() => (commit(), setPreview(!preview))}>
          {preview ? 'Write' : 'Preview'}
        </Button>
      </div>
      {preview ? (
        <div className="bio preview">{text ? <Markdown>{text}</Markdown> : <span className="muted">Nothing written yet.</span>}</div>
      ) : (
        <Textarea
          ref={ref}
          className="bio-input"
          value={text}
          onFocus={() => (focused.current = true)}
          onChange={(_, d) => setText(d.value)}
          onBlur={commit}
          placeholder="Their life story, memories, what they were like…"
          resize="vertical"
        />
      )}
      <AutoField label="Research notes" value={notes} onSave={onSave('notes')} multiline hint="Private notes, not part of the story" />
    </div>
  );
}

const EVENT_KINDS = [
  'education',
  'work',
  'residence',
  'migration',
  'military',
  'religion',
  'medical',
  'award',
  'custom',
].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }));

function Rows<T extends { id: number }>(props: {
  title: string;
  items: T[];
  add: () => Promise<unknown>;
  addLabel: string;
  render: (item: T, update: (row: Row) => Promise<unknown>) => React.ReactNode;
  table: string;
  act: Act;
}) {
  return (
    <div className="rows">
      {props.items.length === 0 && <p className="muted">None recorded.</p>}
      {props.items.map((it) => (
        <div key={it.id} className="row-card">
          <div className="row-fields">{props.render(it, (row) => props.act(() => api.updateRow(props.table, it.id, row)))}</div>
          <Tooltip content="Remove" relationship="label">
            <Button appearance="subtle" icon={<DeleteRegular />} onClick={() => props.act(() => api.deleteRow(props.table, it.id))} />
          </Tooltip>
        </div>
      ))}
      <Button icon={<AddRegular />} onClick={props.add}>
        {props.addLabel}
      </Button>
    </div>
  );
}

function Events({ detail, act }: { detail: PersonDetail; act: Act }) {
  const pid = detail.person.id;
  return (
    <Rows
      title="Life events"
      table="event"
      act={act}
      items={detail.events}
      addLabel="Add an event"
      add={() => act(() => api.addRow('event', { person_id: pid, kind: 'education' }, 'Add event'))}
      render={(e, update) => (
        <>
          <div className="grid2">
            <Select label="Kind" value={e.kind} options={EVENT_KINDS} onChange={(kind) => update({ kind })} />
            <AutoField label="What" value={e.title} onSave={(title) => update({ title })} placeholder="e.g. Makerere University" />
          </div>
          <div className="grid2">
            <AutoField label="When" value={e.date} onSave={(date) => update({ date })} placeholder="1968-1971" />
            <AutoField label="Where" value={e.place} onSave={(place) => update({ place })} list="places" />
          </div>
          <AutoField label="Details" value={e.description} onSave={(description) => update({ description })} multiline />
        </>
      )}
    />
  );
}

interface NameRow {
  id: number;
  kind: string;
  given: string | null;
  surname: string | null;
}
interface ContactRow {
  id: number;
  kind: string;
  value: string | null;
}

function NamesAndContacts({ detail, act }: { detail: PersonDetail; act: Act }) {
  const pid = detail.person.id;
  return (
    <div className="form">
      <h4>Other names</h4>
      <Rows
        title="Other names"
        table="person_name"
        act={act}
        items={detail.names as unknown as NameRow[]}
        addLabel="Add a name"
        add={() => act(() => api.addRow('person_name', { person_id: pid, kind: 'married' }, 'Add name'))}
        render={(n, update) => (
          <div className="grid3">
            <Select
              label="Kind"
              value={n.kind}
              options={['married', 'birth', 'alias', 'religious', 'other'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }))}
              onChange={(kind) => update({ kind })}
            />
            <AutoField label="First name(s)" value={n.given} onSave={(given) => update({ given })} />
            <AutoField label="Surname" value={n.surname} onSave={(surname) => update({ surname })} />
          </div>
        )}
      />
      <h4>Contact details</h4>
      <Rows
        title="Contacts"
        table="contact"
        act={act}
        items={detail.contacts as unknown as ContactRow[]}
        addLabel="Add contact details"
        add={() => act(() => api.addRow('contact', { person_id: pid, kind: 'phone' }, 'Add contact'))}
        render={(c, update) => (
          <div className="grid2">
            <Select
              label="Kind"
              value={c.kind}
              options={['phone', 'email', 'address', 'social', 'other'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }))}
              onChange={(kind) => update({ kind })}
            />
            <AutoField label="Details" value={c.value} onSave={(value) => update({ value })} />
          </div>
        )}
      />
    </div>
  );
}

function CustomFields({ detail, act }: { detail: PersonDetail; act: Act }) {
  const [name, setName] = useState('');
  const fields = detail.custom as { field_id: number; name: string; value: string | null }[];
  return (
    <div className="form">
      <p className="muted">Your own fields, shared by everyone in this tree (for example: school, church, regiment, favourite saying).</p>
      {fields.map((f) => (
        <div key={f.field_id} className="row-card">
          <div className="row-fields">
            <AutoField label={f.name} value={f.value} onSave={(v) => act(() => api.setCustomValue(f.field_id, detail.person.id, v))} />
          </div>
          <Tooltip content={`Remove the field "${f.name}" from everyone`} relationship="label">
            <Button appearance="subtle" icon={<DeleteRegular />} onClick={() => act(() => api.deleteRow('custom_field', f.field_id, `Remove field ${f.name}`))} />
          </Tooltip>
        </div>
      ))}
      <div className="row">
        <Input className="grow" placeholder="New field name" value={name} onChange={(_, d) => setName(d.value)} />
        <Button
          icon={<AddRegular />}
          disabled={!name.trim()}
          onClick={async () => {
            await act(() => api.addRow('custom_field', { name: name.trim(), ord: fields.length + 1 }, `Add field ${name.trim()}`));
            setName('');
          }}
        >
          Add field
        </Button>
      </div>
    </div>
  );
}
