// Maps a raw SMBIOS memory type code to a name, using src/data/memory-types.json.
// Pure, never throws. A code missing from the table is `unknown` with the raw
// code kept so the UI can show "unknown (code N)" instead of a dash.
//
// SMBIOS has no separate codes for LPDDR4X or LPDDR5X: they report as 30 and
// 35. `alsoReportedAs` says so instead of pretending to know which one it is.

import table from '../data/memory-types.json' with { type: 'json' };

export type MemoryFamily = 'DDR' | 'LPDDR' | 'HBM' | 'legacy';

export type MemoryTypeResult =
  | {
      status: 'ok';
      code: number;
      name: string;
      family: MemoryFamily;
      generation: number | null;
      lowPower: boolean;
      alsoReportedAs: string[];
    }
  | { status: 'unknown'; code: number | null }
  | { status: 'unavailable' };

interface Entry {
  name: string;
  family: string;
  generation: number | null;
  lowPower: boolean;
  alsoReportedAs?: string[];
}

const TYPES = table.types as Record<string, Entry>;

export function memoryType(code: number | null | undefined): MemoryTypeResult {
  if (code === null || code === undefined) return { status: 'unavailable' };
  if (!Number.isInteger(code)) return { status: 'unknown', code: null };
  const key = String(code);
  const e = Object.prototype.hasOwnProperty.call(TYPES, key) ? TYPES[key] : undefined;
  if (!e) return { status: 'unknown', code };
  return {
    status: 'ok',
    code,
    name: e.name,
    family: e.family as MemoryFamily,
    generation: e.generation,
    lowPower: e.lowPower,
    alsoReportedAs: [...(e.alsoReportedAs ?? [])],
  };
}
