// The progress channel (ADR 0015): event "scan-progress", payload
// { stage, state }. Both are checked against fixed lists here too; anything
// else is dropped. STAGES must equal collect::STAGES (progress.test.ts).

export const PROGRESS_EVENT = 'scan-progress';

export const STAGES = [
  'wmi.os', 'wmi.bios', 'wmi.cpu', 'wmi.memory', 'wmi.video', 'dxgi', 'registry.vram', 'wmi.npu',
  'wmi.storage', 'tpm', 'wmi.volumes', 'wmi.battery', 'powercfg.battery', 'wmi.services', 'tasks', 'startup',
  'disk.health', 'sample', 'wmi.processes', 'elevated', 'file_info', 'access', 'signatures',
] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_STATES = ['started', 'ok', 'partial', 'timeout', 'failed'] as const;
export type StageState = (typeof STAGE_STATES)[number];

export interface ProgressEvent {
  stage: Stage;
  state: StageState;
}

const STAGE_SET = new Set<string>(STAGES);
const STATE_SET = new Set<string>(STAGE_STATES);

/** The event payload, or null when it is not exactly a listed stage and state. */
export function parseProgress(payload: unknown): ProgressEvent | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const o = payload as Record<string, unknown>;
  if (Object.keys(o).length !== 2) return null;
  const { stage, state } = o;
  if (typeof stage !== 'string' || !STAGE_SET.has(stage)) return null;
  if (typeof state !== 'string' || !STATE_SET.has(state)) return null;
  return { stage: stage as Stage, state: state as StageState };
}

export type ProgressMap = Partial<Record<Stage, StageState>>;

export const applyProgress = (m: ProgressMap, e: ProgressEvent): ProgressMap => ({ ...m, [e.stage]: e.state });

/** Stages that have ended (any state but started). */
export const finishedCount = (m: ProgressMap): number =>
  Object.values(m).filter((s) => s !== undefined && s !== 'started').length;
