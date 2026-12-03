// "Does your hardware fit your work?" (SPEC-WINDOWS-V1 §4). The two
// choosers re-run evaluate() only: instant, no new analysis.

import type { Evaluated } from '../engine/analyze.ts';
import type { VerdictRow } from '../engine/verdict.ts';
import { AI_KEYS, PROFILE_KEYS } from '../engine/verdict.ts';
import { Missing, MsgText, Tag, type Tone } from './components.tsx';
import { type T } from './i18n.ts';

export const LEVEL_TONE: Record<0 | 1 | 2, Tone> = { 0: 'bad', 1: 'warn', 2: 'ok' };
const LABEL_TONE = { fit: 'ok', borderline: 'warn', insufficient: 'bad' } as const;

type Rec = Record<string, string | number>;
const n = (r: Rec, k: string): number | null => (typeof r[k] === 'number' ? (r[k] as number) : null);
const s = (r: Rec, k: string): string => (typeof r[k] === 'string' ? (r[k] as string) : '');

/** What the laptop has, for one row; the engine's numbers in words. */
export function haveText(t: T, row: VerdictRow): string {
  if (row.status !== 'ok') return '';
  const h = row.have;
  switch (row.key) {
    case 'cpu':
      return t('ui.verdict.have.cpu', { date: s(h, 'date'), tier: t(`ui.cpu_tier.${s(h, 'tier')}`) });
    case 'ram':
      return t('ui.unit.gb', { n: n(h, 'gb') ?? 0 });
    case 'threads':
      return n(h, 'cores') !== null
        ? t('ui.verdict.have.threads_cores', { threads: n(h, 'threads') ?? 0, cores: n(h, 'cores') ?? 0 })
        : t('ui.verdict.have.threads', { threads: n(h, 'threads') ?? 0 });
    case 'storage_type':
      return t(`ui.storage_kind.${s(h, 'kind')}`);
    case 'storage_size':
      return t('ui.unit.gb', { n: n(h, 'gb') ?? 0 });
    case 'gpu':
      return s(h, 'kind') === 'discrete'
        ? n(h, 'vramGB') !== null
          ? t('ui.verdict.have.gpu_discrete_vram', { vramGB: n(h, 'vramGB') ?? 0 })
          : t('ui.verdict.have.gpu_discrete')
        : t(`ui.memory_arch.${s(h, 'kind')}`);
    case 'virtualization':
      return t(n(h, 'enabled') === 1 ? 'ui.verdict.have.virt_on' : 'ui.verdict.have.virt_off');
    case 'ai_memory':
      return t('ui.unit.gb', { n: n(h, 'gb') ?? 0 });
  }
}

/** What this work needs, for one row. */
export function needText(t: T, row: VerdictRow): string {
  const d = row.need;
  switch (row.key) {
    case 'cpu':
      return s(d, 'floorDate')
        ? t('ui.verdict.need.cpu', { floorDate: s(d, 'floorDate'), tier: t(`ui.cpu_tier.${s(d, 'tier')}`) })
        : t('ui.verdict.need.cpu_tier', { tier: t(`ui.cpu_tier.${s(d, 'tier') || 'budget'}`) });
    case 'ram':
    case 'ai_memory':
      return t('ui.verdict.need.min_good_gb', { min: n(d, 'min') ?? 0, good: n(d, 'good') ?? 0 });
    case 'threads':
      return t('ui.verdict.need.min_good_threads', { min: n(d, 'min') ?? 0, good: n(d, 'good') ?? 0 });
    case 'storage_type':
      return t(n(d, 'fast') === 1 ? 'ui.verdict.need.fast_storage' : 'ui.verdict.need.any_ssd');
    case 'storage_size':
      return t('ui.verdict.need.at_least_gb', { gb: n(d, 'gb') ?? 0 });
    case 'gpu':
      return t('ui.verdict.need.gpu', { vramGB: n(d, 'vramGB') ?? 0 });
    case 'virtualization':
      return t('ui.verdict.need.virt');
  }
}

interface Props {
  t: T;
  evaluated: Evaluated;
  onProfile: (k: string) => void;
  onAi: (k: string) => void;
}

function Chips({ keys, name, current, onPick, label }: {
  keys: string[]; name: (k: string) => string; current: string; onPick: (k: string) => void; label: string;
}) {
  return (
    <div class="qrow" role="group" aria-label={label}>
      <div class="qlbl">{label}</div>
      <div class="chips">
        {keys.map((k) => (
          <button type="button" key={k} class={k === current ? 'on' : undefined} aria-pressed={k === current} onClick={() => onPick(k)}>
            {name(k)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function VerdictBox({ t, evaluated, onProfile, onAi }: Props) {
  const v = evaluated.verdict;
  return (
    <section class="verdict" aria-labelledby="verdict-h">
      <h2 id="verdict-h">{t('ui.verdict.title')}</h2>
      <Chips keys={PROFILE_KEYS} name={(k) => t(`ui.profile.${k}`)} current={evaluated.profile} onPick={onProfile} label={t('ui.verdict.profile_label')} />
      <Chips keys={AI_KEYS} name={(k) => t(`ui.ai_usage.${k}`)} current={evaluated.aiUsage} onPick={onAi} label={t('ui.verdict.ai_label')} />
      {v.status === 'ok' ? (
        <>
          <div class="score">
            <div class={`ring r-${LABEL_TONE[v.label]}`} aria-label={t('ui.verdict.score_aria', { pct: v.scorePct })}>
              {t('ui.unit.pct', { n: v.scorePct })}
            </div>
            <div class="vtext">
              <b>{t(`ui.verdict.label.${v.label}`)}</b>
              <span><MsgText t={t} m={v.headline} /></span>
            </div>
          </div>
          {v.issues.length ? (
            <ul class="up">
              {v.issues.map((m, i) => (
                <li key={i}><MsgText t={t} m={m} /></li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p class="hint">{t(`ui.verdict.unknown.${v.status === 'error' ? 'internal_error' : v.reason}`)}</p>
      )}
      {v.status !== 'error' && v.rows.length ? (
        <table class="cmp">
          <thead>
            <tr>
              <th scope="col">{t('ui.verdict.col.item')}</th>
              <th scope="col">{t('ui.verdict.col.have')}</th>
              <th scope="col">{t('ui.verdict.col.need')}</th>
              <th scope="col">{t('ui.verdict.col.result')}</th>
            </tr>
          </thead>
          <tbody>
            {v.rows.map((row) => (
              <tr key={row.key}>
                <td>{t(`ui.verdict.row.${row.key}`)}</td>
                <td>{row.status === 'ok' ? haveText(t, row) : <Missing t={t} status={row.status} />}</td>
                <td>{needText(t, row)}</td>
                <td>{row.status === 'ok' ? <Tag tone={LEVEL_TONE[row.level]}>{t(`ui.level.${row.level}`)}</Tag> : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
