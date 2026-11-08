// Normalization at the engine boundary (ADR 0004, SPEC-WINDOWS-V1 §5.3).
//
// Contract:
// - Never throws, for any input.
// - Never rejects the whole payload. A corrupted field becomes
//   `parse_failed` with its raw value kept; everything else passes.
// - Lists are always arrays: null/undefined -> [], a lone element -> [it]
//   (the exact v3 PowerShell failure), invalid items are dropped and
//   reported.
// - Output always conforms to the schema it was normalized against.
// - Every repair is recorded in `issues` for the Diagnostics tab.
//
// Pure: no OS, file or network access.

import {
  Kind,
  OptionalKind,
  type Static,
  type TObject,
  type TSchema,
} from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { FIELD_REASONS, FIELD_STATUSES, LH_KIND, type FieldStatus } from '../../schema/src/field.ts';
import { LH_ELEVATED, SCHEMA_VERSION, Snapshot } from '../../schema/src/snapshot.ts';

export type IssueCode =
  | 'missing'
  | 'parse_failed'
  | 'unexpected_shape'
  | 'single_element_wrapped'
  | 'dropped_item'
  | 'schema_version'
  | 'internal_error';

export interface NormalizeIssue {
  path: string;
  code: IssueCode;
  detail: string;
  raw?: unknown;
}

export interface NormalizeResult<T> {
  value: T;
  issues: NormalizeIssue[];
}

export interface SnapshotResult {
  /** Normalized snapshot. Its schemaVersion is the version it conforms to. */
  snapshot: Static<typeof Snapshot>;
  issues: NormalizeIssue[];
  schema: {
    received: number | null;
    supported: number;
    compatibility: 'same' | 'older' | 'newer' | 'unknown';
  };
}

const STATUS_SET = new Set<string>(FIELD_STATUSES);
const REASON_SET = new Set<string>(FIELD_REASONS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Sentinel: a required primitive inside a list item was invalid -> drop the item. */
const INVALID = Symbol('invalid');

interface Ctx {
  issues: NormalizeIssue[];
  inListItem: boolean;
}

type Sch = TSchema & Record<string | symbol, unknown>;

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const own = (o: Record<string, unknown>, k: string): unknown =>
  Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;

/** Normalize any input against any schema built from schema/src. */
export function normalize<T extends TSchema>(schema: T, input: unknown): NormalizeResult<Static<T>> {
  const ctx: Ctx = { issues: [], inListItem: false };
  try {
    return { value: norm(schema as Sch, input, '$', ctx, false) as Static<T>, issues: ctx.issues };
  } catch (e) {
    ctx.issues.push({ path: '$', code: 'internal_error', detail: errText(e) });
    return { value: safeCreate(schema) as Static<T>, issues: ctx.issues };
  }
}

export function normalizeSnapshot(input: unknown): SnapshotResult {
  const received = isObj(input) && Number.isInteger(input.schemaVersion) ? (input.schemaVersion as number) : null;
  const compatibility =
    received === null ? 'unknown' : received === SCHEMA_VERSION ? 'same' : received < SCHEMA_VERSION ? 'older' : 'newer';

  const { value, issues } = normalize(Snapshot, received !== null && received < 3 ? upgradeV2(input) : input);
  // The normalized object conforms to SCHEMA_VERSION; what was received is
  // reported separately rather than overwritten silently.
  value.schemaVersion = SCHEMA_VERSION;
  if (compatibility !== 'same') {
    issues.unshift({
      path: '$.schemaVersion',
      code: 'schema_version',
      detail: `received ${received ?? 'none'}, engine supports ${SCHEMA_VERSION} (${compatibility})`,
      raw: isObj(input) ? input.schemaVersion : undefined,
    });
  }
  return { snapshot: value, issues, schema: { received, supported: SCHEMA_VERSION, compatibility } };
}

/**
 * v2 -> v3 (ADR 0012 §2). A v2 collector sent each task action as one
 * string, Execute and Arguments joined by a space; v3 has {execute,
 * arguments}. Splitting the string again would guess where the program
 * name ends, so the strings move, unchanged, to legacyActions and actions
 * is empty. Copies only the objects on that path: the input is never
 * modified. Everything else in v3 is Optional and simply absent.
 */
function upgradeV2(input: unknown): unknown {
  try {
    if (!isObj(input)) return input;
    const auto = own(input, 'autostart');
    const tasks = isObj(auto) ? own(auto, 'scheduledTasks') : undefined;
    const list = isObj(tasks) ? own(tasks, 'value') : undefined;
    if (!isObj(auto) || !isObj(tasks) || !Array.isArray(list)) return input;
    const value = list.map((t) => {
      if (!isObj(t)) return t;
      const raw = own(t, 'actions');
      const actions = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
      if (!actions.some((a) => typeof a === 'string')) return t;
      return { ...t, actions: [], legacyActions: actions.filter((a) => typeof a === 'string') };
    });
    return { ...input, autostart: { ...auto, scheduledTasks: { ...tasks, value } } };
  } catch {
    return input;
  }
}

// ---------------------------------------------------------------------------

function norm(schema: Sch, input: unknown, path: string, ctx: Ctx, elevated: boolean): unknown {
  const kind = schema[LH_KIND];
  if (kind === 'field') return normField(schema, input, path, ctx, elevated);
  if (kind === 'list') return normList(schema, input, path, ctx, elevated);

  switch (schema[Kind]) {
    case 'Object':
      return normObject(schema, input, path, ctx);
    case 'Array':
      return toArray(input, path, ctx)
        .map((x, i) => norm(schema.items as Sch, x, `${path}[${i}]`, ctx, false))
        .filter((x) => x !== INVALID);
    default:
      return normLeaf(schema, input, path, ctx);
  }
}

function normObject(schema: Sch, input: unknown, path: string, ctx: Ctx): unknown {
  const properties = (schema as unknown as { properties: Record<string, Sch> }).properties;
  let src: Record<string, unknown> = {};
  if (isObj(input)) src = input;
  else if (input !== undefined) {
    ctx.issues.push({ path, code: 'unexpected_shape', detail: `expected object, got ${typeName(input)}`, raw: input });
  }

  const out: Record<string, unknown> = {};
  for (const [key, propSchema] of Object.entries(properties)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const isElevated = propSchema[LH_ELEVATED] === true;
    const isOptional = propSchema[OptionalKind] === 'Optional';
    const v = own(src, key);
    if (isOptional && !isElevated && v === undefined) continue;
    const r = norm(propSchema, v, `${path}.${key}`, ctx, isElevated);
    if (r === INVALID) return INVALID;
    out[key] = r;
  }
  return out;
}

function normField(schema: Sch, input: unknown, path: string, ctx: Ctx, elevated: boolean) {
  const valueSchema = (schema as unknown as TObject).properties.value as Sch;

  if (input === undefined || input === null) {
    if (!elevated) ctx.issues.push({ path, code: 'missing', detail: 'field absent from payload' });
    return elevated
      ? { value: null, status: 'needs_admin' as FieldStatus, source: 'elevated_helper' }
      : { value: null, status: 'unavailable' as FieldStatus, source: 'missing_in_payload' };
  }

  if (!isObj(input) || !('status' in input)) {
    return parseFailed(ctx, path, 'normalizer', input, `expected Field object, got ${typeName(input)}`);
  }

  const source = typeof input.source === 'string' ? input.source : 'unknown';
  const status = input.status;
  if (typeof status !== 'string' || !STATUS_SET.has(status)) {
    return parseFailed(ctx, path, source, input, `invalid status ${JSON.stringify(status)}`);
  }

  const raw = own(input, 'value');
  const value = raw === undefined ? null : raw;
  if (value !== null && !Value.Check(valueSchema, value)) {
    return parseFailed(ctx, path, source, value, `value does not match ${describe(valueSchema)}`);
  }
  if (status === 'ok' && value === null) {
    return parseFailed(ctx, path, source, null, 'status ok but value is null');
  }

  const out: Record<string, unknown> = { value, status, source };
  if ('raw' in input && input.raw !== undefined) out.raw = input.raw;
  copyReason(input, out, path, ctx);
  return out;
}

/**
 * reason is optional and only sharpens Diagnostics, so an invalid one is
 * dropped with an issue; it never costs the field its value.
 */
function copyReason(input: Record<string, unknown>, out: Record<string, unknown>, path: string, ctx: Ctx): void {
  const reason = own(input, 'reason');
  if (reason === undefined) return;
  if (typeof reason === 'string' && REASON_SET.has(reason)) {
    out.reason = reason;
  } else {
    ctx.issues.push({ path: `${path}.reason`, code: 'parse_failed', detail: 'unknown reason; dropped', raw: reason });
  }
}

function normList(schema: Sch, input: unknown, path: string, ctx: Ctx, elevated: boolean) {
  const itemSchema = ((schema as unknown as TObject).properties.value as Sch).items as Sch;

  if (input === undefined || input === null) {
    if (!elevated) ctx.issues.push({ path, code: 'missing', detail: 'list absent from payload' });
    return { value: [], status: (elevated ? 'needs_admin' : 'unavailable') as FieldStatus, source: 'missing_in_payload' };
  }

  let wrapper: Record<string, unknown>;
  if (Array.isArray(input)) {
    ctx.issues.push({ path, code: 'unexpected_shape', detail: 'bare array where a ListField was expected; wrapped' });
    wrapper = { value: input, status: 'ok', source: 'unknown' };
  } else if (isObj(input)) {
    wrapper = input;
  } else {
    ctx.issues.push({ path, code: 'parse_failed', detail: `expected ListField, got ${typeName(input)}`, raw: input });
    return { value: [], status: 'parse_failed' as FieldStatus, source: 'normalizer', raw: input };
  }

  const source = typeof wrapper.source === 'string' ? wrapper.source : 'unknown';
  const statusRaw = wrapper.status;
  const status: FieldStatus =
    typeof statusRaw === 'string' && STATUS_SET.has(statusRaw) ? (statusRaw as FieldStatus) : 'parse_failed';
  if (status === 'parse_failed' && statusRaw !== 'parse_failed') {
    ctx.issues.push({ path, code: 'parse_failed', detail: `invalid status ${JSON.stringify(statusRaw)}`, raw: statusRaw });
  }

  const prev = ctx.inListItem;
  ctx.inListItem = true;
  const items: unknown[] = [];
  toArray(own(wrapper, 'value'), `${path}.value`, ctx).forEach((x, i) => {
    const r = norm(itemSchema, x, `${path}.value[${i}]`, ctx, false);
    if (r === INVALID) {
      ctx.issues.push({ path: `${path}.value[${i}]`, code: 'dropped_item', detail: 'item did not match the schema', raw: x });
    } else {
      items.push(r);
    }
  });
  ctx.inListItem = prev;

  const out: Record<string, unknown> = { value: items, status, source };
  if ('raw' in wrapper && wrapper.raw !== undefined) out.raw = wrapper.raw;
  copyReason(wrapper, out, path, ctx);
  return out;
}

function normLeaf(schema: Sch, input: unknown, path: string, ctx: Ctx): unknown {
  if (input !== undefined && Value.Check(schema, input)) return input;
  const hasDefault = 'default' in schema;
  if (input === undefined && hasDefault) return clone(schema.default);
  if (ctx.inListItem && !hasDefault) return INVALID;
  if (input !== undefined) {
    ctx.issues.push({ path, code: 'parse_failed', detail: `value does not match ${describe(schema)}`, raw: input });
  } else {
    ctx.issues.push({ path, code: 'missing', detail: 'required value absent' });
  }
  return hasDefault ? clone(schema.default) : safeCreate(schema);
}

/** The single rule that fixes the v3 failure class. */
function toArray(v: unknown, path: string, ctx: Ctx): unknown[] {
  if (Array.isArray(v)) return v;
  if (v === undefined || v === null) return [];
  ctx.issues.push({
    path,
    code: 'single_element_wrapped',
    detail: 'a lone element was sent where an array was expected; wrapped into a one-element array',
  });
  return [v];
}

function parseFailed(ctx: Ctx, path: string, source: string, raw: unknown, detail: string) {
  ctx.issues.push({ path, code: 'parse_failed', detail, raw });
  return { value: null, status: 'parse_failed' as FieldStatus, source, raw };
}

function safeCreate(schema: TSchema): unknown {
  try {
    return Value.Create(schema);
  } catch {
    return null;
  }
}

function clone<T>(v: T): T {
  return v === null || typeof v !== 'object' ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function describe(schema: Sch): string {
  const k = schema[Kind];
  if (k === 'Union') {
    return ((schema.anyOf as Sch[] | undefined) ?? []).map(describe).join(' | ');
  }
  if (k === 'Literal') return JSON.stringify(schema.const);
  return typeof k === 'string' ? k.toLowerCase() : 'schema';
}

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
