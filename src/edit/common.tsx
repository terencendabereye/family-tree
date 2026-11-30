import { useMemo, useRef, useState } from 'react';
import { Combobox, Option, Dropdown, Field } from '@fluentui/react-components';
import type { LinkKind } from '../layout/types';
import { displayName, lifeYears, type PartnershipKind, type PersonRow, type TreeData } from '../model';

/** Runs a change, reloads the tree and shows any error. Returns undefined when it failed. */
export type Act = <T>(f: () => Promise<T>) => Promise<T | undefined>;

export const LINK_KINDS: { value: LinkKind; label: string }[] = [
  { value: 'biological', label: 'Birth parent' },
  { value: 'adoptive', label: 'Adoptive parent' },
  { value: 'step', label: 'Step-parent' },
  { value: 'foster', label: 'Foster parent' },
  { value: 'guardian', label: 'Guardian' },
];

export const CHILD_KINDS: { value: LinkKind; label: string }[] = [
  { value: 'biological', label: 'Birth child' },
  { value: 'adoptive', label: 'Adopted child' },
  { value: 'step', label: 'Stepchild' },
  { value: 'foster', label: 'Foster child' },
  { value: 'guardian', label: 'Under their guardianship' },
];

export const PARTNERSHIP_KINDS: { value: PartnershipKind; label: string }[] = [
  { value: 'married', label: 'Married' },
  { value: 'partners', label: 'Partners' },
  { value: 'engaged', label: 'Engaged' },
  { value: 'other', label: 'Other' },
];

export const END_REASONS = [
  { value: '', label: 'Still together' },
  { value: 'separated', label: 'Separated' },
  { value: 'divorced', label: 'Divorced' },
  { value: 'widowed', label: 'Ended by a death' },
  { value: 'other', label: 'Ended (other)' },
];

export const SEXES = [
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'other', label: 'Other' },
  { value: 'unknown', label: 'Not recorded' },
];

export const DATE_HINT = 'Any form: 12 Mar 1950, Mar 1950, 1950, about 1950, before 1950, 1950-1955';

export function Select<T extends string>(props: {
  label?: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const current = props.options.find((o) => o.value === props.value);
  const dd = (
    <Dropdown
      className={props.className}
      value={current?.label ?? ''}
      selectedOptions={[props.value]}
      disabled={props.disabled}
      aria-label={props.label}
      onOptionSelect={(_, d) => props.onChange(d.optionValue as T)}
    >
      {props.options.map((o) => (
        <Option key={o.value} value={o.value}>
          {o.label}
        </Option>
      ))}
    </Dropdown>
  );
  return props.label ? <Field label={props.label}>{dd}</Field> : dd;
}

/** Choose a person by typing part of their name. */
export function PersonPicker(props: {
  data: TreeData;
  exclude?: Set<number>;
  value: number | null;
  onChange: (id: number | null) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState('');
  const matches = useMemo(() => {
    const q = text.trim().toLowerCase();
    return props.data.people
      .filter((p) => !props.exclude?.has(p.id))
      .filter((p) => !q || [p.given, p.middle, p.surname, p.nickname, p.birth_surname].some((x) => x?.toLowerCase().includes(q)))
      .sort((a, b) => displayName(a).localeCompare(displayName(b)))
      .slice(0, 40);
  }, [text, props.data, props.exclude]);
  const chosen = props.value != null ? props.data.people.find((p) => p.id === props.value) : undefined;
  return (
    <Combobox
      freeform
      autoFocus={props.autoFocus}
      placeholder={props.placeholder ?? 'Type a name'}
      value={chosen && !text ? displayName(chosen) : text}
      selectedOptions={props.value != null ? [String(props.value)] : []}
      onInput={(e) => {
        setText((e.target as HTMLInputElement).value);
        props.onChange(null);
      }}
      onOptionSelect={(_, d) => {
        setText('');
        props.onChange(d.optionValue ? Number(d.optionValue) : null);
      }}
    >
      {matches.map((p) => (
        <Option key={p.id} value={String(p.id)} text={displayName(p)}>
          <PersonOptionText p={p} />
        </Option>
      ))}
    </Combobox>
  );
}

export function PersonOptionText({ p }: { p: PersonRow }) {
  const y = lifeYears(p);
  return (
    <span>
      {displayName(p)}
      {y && <span className="muted"> · {y}</span>}
    </span>
  );
}

/**
 * Keeps the last non-null value, so a dialog can stay mounted (and keep its content) while it
 * closes. Unmounting an open Fluent dialog leaves the rest of the page aria-hidden.
 */
export function useSticky<T>(v: T | null): T | null {
  const r = useRef(v);
  if (v != null) r.current = v;
  return r.current;
}

export const clean = (s: string) => {
  const t = s.trim();
  return t === '' ? null : t;
};
