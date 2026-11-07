// Building blocks of the collector -> engine contract (ADR 0004).
//
// Every value the collector reports carries an explicit status, so the UI
// can always say *why* something is missing instead of showing blank, 0
// or "-" (SPEC-WINDOWS-V1 §5.3-B).
//
// Lists are ListField: `value` is ALWAYS an array (default []), never
// null. That rule is the fix for the v3 failure, where PowerShell turned
// one-element arrays into scalars and empty arrays into null.

import { Type, type Static, type TSchema } from '@sinclair/typebox';

export const FIELD_STATUSES = ['ok', 'needs_admin', 'unavailable', 'parse_failed', 'unknown'] as const;
export const FieldStatus = Type.Union(
  FIELD_STATUSES.map((s) => Type.Literal(s)),
  {
    description:
      'ok = value is valid; needs_admin = only the elevated helper can read it; unavailable = source missing, failed or too slow; parse_failed = the raw value could not be interpreted (see raw); unknown = read fine but cannot be classified.',
  },
);
export type FieldStatus = Static<typeof FieldStatus>;

/** Marker stored on the schema so the normalizer can recognise wrappers. */
export const LH_KIND = 'x-lh-kind';

/** A single reported value with provenance. */
export const Field = <T extends TSchema>(value: T, description?: string) =>
  Type.Object(
    {
      value: Type.Union([value, Type.Null()]),
      status: FieldStatus,
      source: Type.String({ description: 'Where the value came from, e.g. "wmi:Win32_Processor.Name".' }),
      raw: Type.Optional(Type.Unknown({ description: 'Original value when status is parse_failed.' })),
    },
    { [LH_KIND]: 'field', ...(description ? { description } : {}) },
  );

/** A reported list with provenance. `value` is always an array. */
export const ListField = <T extends TSchema>(item: T, description?: string) =>
  Type.Object(
    {
      value: Type.Array(item, { default: [] }),
      status: FieldStatus,
      source: Type.String(),
      raw: Type.Optional(Type.Unknown()),
    },
    { [LH_KIND]: 'list', ...(description ? { description } : {}) },
  );

/** Plain list inside a list item (no provenance of its own). Always an array. */
export const List = <T extends TSchema>(item: T) => Type.Array(item, { default: [] });

/** Nullable primitive inside a list item. */
export const Maybe = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()], { default: null });

export type FieldOf<T> = { value: T | null; status: FieldStatus; source: string; raw?: unknown };
export type ListOf<T> = { value: T[]; status: FieldStatus; source: string; raw?: unknown };
