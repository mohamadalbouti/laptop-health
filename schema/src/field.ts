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

// Why a non-ok value is missing, when the collector knows (schema v2,
// ADR 0011). Optional: status alone stays the contract; reason only
// sharpens what Diagnostics shows. A fixed set, never free text: the
// collector must not put system strings here.
export const FIELD_REASONS = ['timeout', 'access_denied', 'not_present', 'query_failed', 'not_supported'] as const;
export const FieldReason = Type.Union(
  FIELD_REASONS.map((s) => Type.Literal(s)),
  {
    description:
      'Optional, only on a non-ok status. timeout = the source exceeded its deadline and was abandoned; access_denied = the OS refused at this privilege level; not_present = the hardware or component does not exist; query_failed = the source returned an error; not_supported = this Windows version or device lacks the source.',
  },
);
export type FieldReason = Static<typeof FieldReason>;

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
      reason: Type.Optional(FieldReason),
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
      reason: Type.Optional(FieldReason),
    },
    { [LH_KIND]: 'list', ...(description ? { description } : {}) },
  );

/** Plain list inside a list item (no provenance of its own). Always an array. */
export const List = <T extends TSchema>(item: T) => Type.Array(item, { default: [] });

/** Nullable primitive inside a list item. */
export const Maybe = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()], { default: null });

export type FieldOf<T> = { value: T | null; status: FieldStatus; source: string; raw?: unknown; reason?: FieldReason };
export type ListOf<T> = { value: T[]; status: FieldStatus; source: string; raw?: unknown; reason?: FieldReason };
