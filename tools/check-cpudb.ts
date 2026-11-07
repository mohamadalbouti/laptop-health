// npm run check:cpudb — validates src/data/cpu-families.json and
// cpu-overrides.json (SPEC-CPU-DATABASE section 9, ADR 0005).
// Fails on: a record without an official source, a malformed date, an
// unknown tier, a pattern that is not a valid regex, an example model that
// does not resolve to its own record, or a date-field rule violation.

import { readFileSync } from 'node:fs';
import { PERFORMANCE_TIERS, identifyCpu } from '../src/engine/cpu-generation.ts';
import { fail } from './lib/walk.ts';

/** Manufacturer domains, plus OEM/platform sites allowed only for availabilitySource. */
const OFFICIAL = /^https:\/\/(?:[a-z0-9-]+\.)*(?:intel\.com|amd\.com|qualcomm\.com)\//;
const OFFICIAL_AVAILABILITY = /^https:\/\/(?:[a-z0-9-]+\.)*(?:intel\.com|amd\.com|qualcomm\.com|microsoft\.com|asus\.com|lenovo\.com|hp\.com|dell\.com|acer\.com|samsung\.com)\//;
const YM = /^(20[0-3]\d)-(0[1-9]|1[0-2])$/;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_KEYS = new Set([
  'id', 'pattern', 'exampleModels', 'vendor', 'family', 'codename', 'launchDate', 'availabilityDate',
  'availabilitySource', 'architectureDate', 'architectureSource', 'performanceTier', 'tierByModelNumber',
  'npuTops', 'memorySoldered', 'maxMemoryGB', 'unifiedMemory', 'notes', 'source',
]);
const REQUIRED = ['id', 'pattern', 'exampleModels', 'vendor', 'family', 'codename', 'launchDate', 'performanceTier',
  'npuTops', 'memorySoldered', 'maxMemoryGB', 'unifiedMemory', 'notes', 'source'];

const months = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
const en = JSON.parse(readFileSync('src/locales/en.json', 'utf8')) as Record<string, unknown>;
const enNotes = (en.notes ?? {}) as Record<string, unknown>;

const problems: string[] = [];
const ids = new Set<string>();

function checkFile(file: string, layer: 'family' | 'override') {
  const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (typeof data.reviewedAt !== 'string' || !YM.test(data.reviewedAt)) problems.push(`${file}: reviewedAt must be YYYY-MM`);
  if (!Array.isArray(data.records)) return problems.push(`${file}: records must be an array`);

  if (layer === 'family') {
    for (const [i, rule] of ((data.tierRules ?? []) as Array<Record<string, unknown>>).entries()) {
      try { new RegExp(String(rule.pattern), 'i'); } catch { problems.push(`${file}: tierRules[${i}] invalid regex`); }
      if (!PERFORMANCE_TIERS.includes(rule.tier as never)) problems.push(`${file}: tierRules[${i}] unknown tier ${String(rule.tier)}`);
    }
  }

  for (const r of data.records as Array<Record<string, unknown>>) {
    const at = `${file} ${String(r.id ?? '?')}`;
    for (const k of Object.keys(r)) if (!ALLOWED_KEYS.has(k)) problems.push(`${at}: unknown field "${k}"`);
    for (const k of REQUIRED) if (!(k in r)) problems.push(`${at}: missing "${k}"`);

    if (typeof r.id !== 'string' || !ID.test(r.id)) problems.push(`${at}: id must be kebab-case`);
    else if (ids.has(r.id)) problems.push(`${at}: duplicate id`);
    else ids.add(r.id);

    try { new RegExp(String(r.pattern), 'i'); } catch { problems.push(`${at}: pattern is not a valid regex`); }
    if (typeof r.source !== 'string' || !OFFICIAL.test(r.source)) problems.push(`${at}: source must be an official manufacturer URL`);
    if (!PERFORMANCE_TIERS.includes(r.performanceTier as never)) problems.push(`${at}: unknown performanceTier`);
    if ('tierByModelNumber' in r && typeof r.tierByModelNumber !== 'boolean') problems.push(`${at}: tierByModelNumber must be boolean`);
    if (!(r.npuTops === null || (typeof r.npuTops === 'number' && r.npuTops >= 0))) problems.push(`${at}: npuTops must be >= 0 or null`);
    if (typeof r.memorySoldered !== 'boolean') problems.push(`${at}: memorySoldered must be boolean`);
    if (typeof r.unifiedMemory !== 'boolean') problems.push(`${at}: unifiedMemory must be boolean`);
    if (!(r.maxMemoryGB === null || (typeof r.maxMemoryGB === 'number' && r.maxMemoryGB > 0))) problems.push(`${at}: maxMemoryGB must be > 0 or null`);

    for (const k of ['launchDate', 'availabilityDate', 'architectureDate'] as const) {
      if (k in r && (typeof r[k] !== 'string' || !YM.test(r[k] as string))) problems.push(`${at}: ${k} must be YYYY-MM`);
    }

    // ADR 0005: availabilityDate needs its own official source and a gap > 3 months.
    if ('availabilityDate' in r) {
      if (typeof r.availabilitySource !== 'string' || !OFFICIAL_AVAILABILITY.test(r.availabilitySource)) {
        problems.push(`${at}: availabilityDate needs an official availabilitySource`);
      }
      if (YM.test(String(r.availabilityDate)) && YM.test(String(r.launchDate))) {
        const gap = months(r.availabilityDate as string) - months(r.launchDate as string);
        if (gap <= 3) problems.push(`${at}: availabilityDate only when the gap exceeds 3 months (gap ${gap})`);
      }
    } else if ('availabilitySource' in r) problems.push(`${at}: availabilitySource without availabilityDate`);

    // architectureDate only for rebadges: older than the record's own date.
    if ('architectureDate' in r) {
      if (typeof r.architectureSource !== 'string' || !OFFICIAL.test(r.architectureSource)) {
        problems.push(`${at}: architectureDate needs an official architectureSource`);
      }
      const own = (r.availabilityDate ?? r.launchDate) as string;
      if (YM.test(String(r.architectureDate)) && YM.test(own) && months(r.architectureDate as string) >= months(own)) {
        problems.push(`${at}: architectureDate must be older than the record's own date, otherwise omit it`);
      }
      if (!((r.notes ?? []) as string[]).includes('rebadged_older_architecture')) {
        problems.push(`${at}: architectureDate requires the rebadged_older_architecture note`);
      }
    } else if ('architectureSource' in r) problems.push(`${at}: architectureSource without architectureDate`);

    if (!Array.isArray(r.notes)) problems.push(`${at}: notes must be an array`);
    else for (const n of r.notes) if (typeof n !== 'string' || !(n in enNotes)) problems.push(`${at}: note key "${String(n)}" missing in en.json notes`);

    if (!Array.isArray(r.exampleModels) || r.exampleModels.length === 0) {
      problems.push(`${at}: exampleModels must list at least one real processor name`);
    } else {
      for (const ex of r.exampleModels) {
        const hit = identifyCpu(ex, { skipOverrides: layer === 'family' });
        if (hit.status !== 'ok' || hit.record.id !== r.id) {
          problems.push(`${at}: example "${String(ex)}" resolves to ${hit.status === 'ok' ? hit.record.id : hit.reason}`);
        }
      }
    }
  }
}

checkFile('src/data/cpu-overrides.json', 'override');
checkFile('src/data/cpu-families.json', 'family');
fail(problems, `CPU database valid (${ids.size} records)`);
