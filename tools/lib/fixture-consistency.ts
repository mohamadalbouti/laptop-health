// Internal consistency of a fixture snapshot. A fixture whose dates
// contradict each other still passes schema validation, and the engine
// guards then turn the contradiction into "unavailable"; the test passes
// while testing nothing. That happened: real-ryzen-4700u had every process
// starting five months after collectedAt, so lifetime CPU was never
// computed on the most trustworthy fixture.
//
// Rules (all relative to the snapshot's own collectedAt):
//   - collectedAt is a zoned ISO date-time
//   - no date or date-time anywhere in the snapshot is after collectedAt
//     (covers process start times, BIOS date, Windows install date,
//     driver dates, task run times)
//   - every date-time carries a zone
//   - no process starts before the last boot (collectedAt - uptimeHours)
//
// Used by the generator (build-fixtures.ts refuses to write a fixture that
// breaks a rule) and by check:fixtures on every committed file. A fixture
// that breaks a rule on purpose declares exactly which problems it has
// (DELIBERATELY_INCONSISTENT in synth.ts); any other problem still fails.

import { toEpochMs } from '../../src/engine/fields.ts';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_LIKE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Slack on the boot time. uptimeHours is reported rounded (v3: whole hours
 * or one decimal), so boot is only known to within that rounding.
 */
export const BOOT_TOLERANCE_MS = 60 * 60 * 1000;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Array elements with a pid are named by it, so messages stay stable when lists are reordered. */
const elementName = (v: unknown, i: number): string =>
  isObj(v) && typeof v.pid === 'number' ? `[pid=${v.pid}]` : `[${i}]`;

/** Path without the Field wrapper's ".value". */
const tidy = (path: string): string => path.replace(/\.value(?=$|\.|\[)/g, '');

export function consistencyProblems(snapshot: unknown): string[] {
  const problems: string[] = [];
  if (!isObj(snapshot)) return ['snapshot is not an object'];

  const collectedAtRaw = snapshot.collectedAt;
  const now = toEpochMs(collectedAtRaw);
  if (now === null) return [`collectedAt: ${JSON.stringify(collectedAtRaw)} is not a zoned ISO date-time`];
  const nowText = String(collectedAtRaw);

  // 1. No date in the future, every date-time zoned.
  const walk = (v: unknown, path: string, depth: number): void => {
    if (depth > 32) return;
    if (typeof v === 'string') {
      if (DATE_ONLY.test(v)) {
        // A date is "after" collectedAt only if the whole day is.
        const day = Date.parse(`${v}T00:00:00Z`);
        if (Number.isFinite(day) && day > now) problems.push(`${tidy(path)}: ${v} is after collectedAt ${nowText}`);
      } else if (DATE_TIME_LIKE.test(v) && path !== 'collectedAt') {
        const t = toEpochMs(v);
        if (t === null) problems.push(`${tidy(path)}: ${v} has no timezone`);
        else if (t > now) problems.push(`${tidy(path)}: ${v} is after collectedAt ${nowText}`);
      }
      return;
    }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}${elementName(x, i)}`, depth + 1));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, depth + 1);
  };
  walk(snapshot, '', 0);

  // 2. No process older than the last boot.
  const system = isObj(snapshot.system) ? snapshot.system : {};
  const uptime = isObj(system.uptimeHours) ? system.uptimeHours : {};
  const sample = isObj(snapshot.sample) ? snapshot.sample : {};
  const processes = isObj(sample.processes) && Array.isArray(sample.processes.value) ? sample.processes.value : [];
  if (uptime.status === 'ok' && typeof uptime.value === 'number' && uptime.value >= 0) {
    const boot = now - uptime.value * 3_600_000;
    processes.forEach((p, i) => {
      const start = isObj(p) ? toEpochMs(p.startTime) : null;
      if (start !== null && start < boot - BOOT_TOLERANCE_MS) {
        problems.push(
          `sample.processes${elementName(p, i)}.startTime: ${String((p as Record<string, unknown>).startTime)} is before the last boot (collectedAt - uptimeHours ${uptime.value as number})`,
        );
      }
    });
  }

  return problems;
}
