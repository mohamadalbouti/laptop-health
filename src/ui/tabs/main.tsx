// Overview, mining & stealth, hardware age, AI readiness.

import type { AlertLevel } from '../../engine/hardware-facts.ts';
import type { PersistenceItem, RiskLevel } from '../../engine/risk-score.ts';
import { INDICATORS } from '../../engine/risk-score.ts';
import { Alert, Bar, CopyButton, KV, Missing, MsgText, Section, Sys, Tag, type Tone } from '../components.tsx';
import { LEVEL_TONE } from '../Verdict.tsx';
import { field, num, processes, str } from '../view.ts';
import { isErr, type TabProps } from './shared.ts';

/** Engine alert levels to colours: attention amber, high orange, critical red. */
export const ALERT_TONE: Record<AlertLevel, Tone> = { 1: 'warn', 2: 'high', 3: 'bad' };

const RISK_TONE: Record<RiskLevel | 'unknown', Tone> = { none: 'ok', review: 'warn', strong: 'bad', unknown: 'mut' };

function SectionFailed({ t }: Pick<TabProps, 't'>) {
  return <Alert tone="warn" title={t('ui.tab.failed_title')}>{t('ui.tab.section_error')}</Alert>;
}

/** The one box of a tab about administrator rights (ADR 0024 §2). "Press
 *  Unlock" only with the button right there; otherwise it says why these
 *  readings are missing. `detail` replaces that reason with the tab's own.
 *  `t` already swaps engine notes that name Unlock (`withoutUnlock`). */
export function AccessNote({ t, onUnlock, text, detail, storeEdition }: Pick<TabProps, 't' | 'onUnlock' | 'storeEdition'> & { text?: string | undefined; detail?: string | undefined }) {
  if (onUnlock) {
    return (
      <Alert tone="acc" title={t('ui.unlock.needs_title')}>
        {text ? <p>{text}</p> : null}
        <button type="button" class="btn" onClick={onUnlock}>
          {t('ui.unlock.button')}
        </button>
      </Alert>
    );
  }
  return (
    <Alert tone="acc" title={t('ui.no_unlock.title')}>
      {text ? <p>{text}</p> : null}
      <p>{detail ?? t(storeEdition ? 'ui.store.not_available' : 'ui.unlock.not_available')}</p>
    </Alert>
  );
}

// ---------------------------------------------------------------- overview

export function Overview({ t, p, round, onUnlock, storeEdition, goTo }: TabProps) {
  const s = p.normalized.snapshot;
  const facts = isErr(p.facts) ? null : p.facts;
  const risk = isErr(p.risk) || p.risk.status !== 'ok' ? null : p.risk;
  const procs = processes(s);
  const topRam = procs.rows.slice(0, 5);
  const topCpu = [...procs.rows].sort((a, b) => (b.cpuPct ?? -1) - (a.cpuPct ?? -1)).slice(0, 5);
  const needsAdmin = isErr(p.diagnostics) ? 0 : p.diagnostics.counts.needs_admin;
  const ramGB = facts?.ramGB.status === 'ok' ? facts.ramGB.value : null;
  const usedPct = facts?.ramUsedPct.status === 'ok' ? facts.ramUsedPct.value : null;
  const load = num(field(s, 'cpu', 'loadPct').value);
  const busy = num(field(s, 'perf', 'diskBusyPct').value);
  const battery = facts?.batteryHealthPct.status === 'ok' ? facts.batteryHealthPct.value : null;
  const tops = facts?.npuTops.status === 'ok' ? facts.npuTops.value : null;
  const cpu = facts?.cpu;

  return (
    <>
      {risk && risk.banner.key !== 'risk.banner.none' ? (
        <Alert tone="warn" title={t('ui.overview.risk_title')}>
          <p><MsgText t={t} m={risk.banner} /></p>
          <button type="button" class="btn ghost" onClick={() => goTo('sec')}>
            {t('ui.overview.open_sec')}
          </button>
        </Alert>
      ) : null}
      {needsAdmin > 0 && round.kind === 'standard' ? (
        <AccessNote t={t} onUnlock={onUnlock} storeEdition={storeEdition} text={t('diag.note.needs_admin', { count: needsAdmin })} />
      ) : null}
      {facts?.lowSpaceVolumes.status === 'ok' && facts.lowSpaceVolumes.value.length ? (
        // The engine sets each volume's level (hardware-facts.ts); the alert
        // takes the most urgent one, and each line says its own.
        <Alert tone={ALERT_TONE[Math.max(...facts.lowSpaceVolumes.value.map((v) => v.level)) as AlertLevel]} title={t('ui.overview.low_space_title')}>
          {facts.lowSpaceVolumes.value.map((v) => (
            <p key={v.id}>
              <Tag tone={ALERT_TONE[v.level]}>{t(`ui.alert_level.${v.level}`)}</Tag> <MsgText t={t} m={{ key: 'ui.overview.low_space', params: { drive: v.id, pct: v.usedPct } }} />
            </p>
          ))}
        </Alert>
      ) : null}
      <div class="grid">
        <div class="card">
          <div class="lbl">{t('ui.card.cpu')}</div>
          <div class="val">{cpu && cpu.status === 'ok' ? <Sys text={`${cpu.record.family}`} /> : <Sys text={cpu?.clean || t('ui.status.unknown')} />}</div>
          <div class="note">
            {cpu && cpu.status === 'ok' ? t('ui.card.cpu_date', { date: cpu.effectiveDate }) : t('ui.card.cpu_unknown')}
          </div>
        </div>
        <div class="card">
          <div class="lbl">{t('ui.card.memory')}</div>
          <div class="val">{ramGB !== null ? t('ui.unit.gb', { n: ramGB }) : <Missing t={t} status={facts?.ramGB.status ?? 'unavailable'} />}</div>
          <div class="note">{usedPct !== null ? t('ui.card.in_use', { pct: usedPct }) : t('ui.status.unavailable')}</div>
          <Bar value={usedPct} />
        </div>
        <div class="card">
          <div class="lbl">{t('ui.card.cpu_load')}</div>
          <div class="val">{load !== null ? t('ui.unit.pct', { n: load }) : <Missing t={t} status={field(s, 'cpu', 'loadPct').status} />}</div>
          <Bar value={load} />
        </div>
        <div class="card">
          <div class="lbl">{t('ui.card.disk_busy')}</div>
          <div class="val">{busy !== null ? t('ui.unit.pct', { n: busy }) : <Missing t={t} status={field(s, 'perf', 'diskBusyPct').status} />}</div>
          <div class="note">{facts?.storage.status === 'ok' ? t(`ui.storage_kind.${facts.storage.value.best}`) : ''}</div>
          <Bar value={busy} />
        </div>
        <div class="card">
          <div class="lbl">{t('ui.card.npu')}</div>
          <div class="val">
            {tops !== null
              ? t('ui.unit.tops', { n: tops })
              : facts?.npuDevices.status === 'ok'
                ? t(facts.npuDevices.value.length ? 'ui.card.npu_present' : 'ui.card.npu_none')
                : <Missing t={t} status={facts?.npuDevices.status ?? 'unavailable'} />}
          </div>
        </div>
        <div class="card">
          <div class="lbl">{t('ui.card.battery')}</div>
          <div class="val">
            {battery !== null ? t('ui.card.battery_health', { pct: battery }) : field(s, 'battery', 'present').value === false ? t('ui.battery.none') : <Missing t={t} status={facts?.batteryHealthPct.status ?? 'unavailable'} />}
          </div>
          {battery !== null ? <Bar value={battery} /> : null}
        </div>
      </div>
      <Section title={t('ui.overview.top_ram')}>
        {procs.status !== 'ok' ? <Missing t={t} status={procs.status} /> : (
          <ul class="toplist">
            {topRam.map((r) => (
              <li key={r.pid}>
                <Sys text={r.name} /> <b>{r.ramMB !== null ? t('ui.unit.mb', { n: r.ramMB }) : '-'}</b>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('ui.overview.top_cpu')} hint={procs.sampleSec !== null ? t('ui.overview.sample', { sec: procs.sampleSec }) : undefined}>
        {procs.status !== 'ok' ? <Missing t={t} status={procs.status} /> : (
          <ul class="toplist">
            {topCpu.map((r) => (
              <li key={r.pid}>
                <Sys text={r.name} /> <b>{r.cpuPct !== null ? t('ui.unit.pct', { n: r.cpuPct }) : '-'}</b>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- mining & stealth

/** Startup entries and tasks. Why the excluded ones are set aside is the
 *  same for all of them, so it is said once above their list. */
function PersistenceList({ t, items }: Pick<TabProps, 't'> & { items: readonly PersistenceItem[] }) {
  if (items.length === 0) return null;
  return (
    <ul class="plist">
      {items.map((x, i) => (
        <li key={i}>
          <Tag tone={x.status === 'review' ? 'warn' : 'mut'}>{t(`ui.sec.persist_kind.${x.kind}`)}</Tag> <b><Sys text={x.name} /></b>
          <div><Sys mono text={x.detail} /></div>
          {x.status === 'review' ? <div class="hint">{x.matched.map((m) => t(`ui.sec.match.${m}`)).join(' · ')}</div> : null}
        </li>
      ))}
    </ul>
  );
}

export function Security({ t, p, onUnlock, storeEdition, round }: TabProps) {
  const r = isErr(p.risk) || p.risk.status !== 'ok' ? null : p.risk;
  // The level is the engine's: the banner it chose names it.
  const banner = r?.banner.key ?? '';
  const level: RiskLevel | 'unknown' = banner.endsWith('.strong') || banner.endsWith('.pool_port')
    ? 'strong' : banner.endsWith('.review') ? 'review' : banner.endsWith('.none') ? 'none' : 'unknown';
  // No sentence twice on a tab (ADR 0025): the access box already says the
  // rights note, and the limits section always says the antivirus one.
  const limited = r !== null && r.limitedWithoutAdmin && round.kind === 'standard';
  const accessBox = limited || storeEdition;
  const said = new Set(['risk.note.not_antivirus', ...(accessBox ? ['risk.note.unlock_adds_paths'] : [])]);
  const excluded = r?.persistence.filter((x) => x.status === 'excluded') ?? [];
  return (
    <>
      {!r ? <SectionFailed t={t} /> : (
        <>
          <Alert tone={RISK_TONE[level]} title={t(`ui.sec.level.${level}`)}>
            <p><MsgText t={t} m={r.banner} /></p>
          </Alert>
          {accessBox ? (
            <AccessNote t={t} onUnlock={onUnlock} storeEdition={storeEdition}
              text={limited ? t('risk.note.unlock_adds_paths') : undefined}
              detail={storeEdition ? t('ui.store.sec_services') : undefined} />
          ) : null}
          {r.notes.filter((m) => !said.has(m.key)).map((m, i) => (
            <p class="hint" key={i}><MsgText t={t} m={m} /></p>
          ))}
          <Section title={t('ui.sec.flagged_title', { count: r.flagged.length })} hint={t('ui.sec.flagged_hint')}>
            {r.scanned === 0 ? <p>{t('ui.sec.flagged_unread')}</p> : r.flagged.length === 0 ? <p>{t('ui.sec.flagged_none', { scanned: r.scanned })}</p> : (
              <div class="scroll">
                <table class="d">
                  <thead>
                    <tr>
                      <th scope="col">{t('ui.sec.col.program')}</th>
                      <th scope="col">{t('ui.sec.col.level')}</th>
                      <th scope="col">{t('ui.sec.col.why')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.flagged.map((f) => (
                      <tr key={f.pid}>
                        <td>
                          <b><Sys text={f.name} /></b>
                          <div><Sys mono text={f.path ?? t('ui.status.unavailable')} /></div>
                          {f.pathFrom === 'service' ? <div class="hint">{t('ui.sec.path_from_service')}</div> : null}
                        </td>
                        <td><Tag tone={RISK_TONE[f.level]}>{t(`ui.sec.level.${f.level}`)}</Tag> <span class="hint">{t('ui.sec.score', { score: f.score })}</span></td>
                        <td>
                          <ul class="reasons">
                            {f.reasons.map((m, i) => <li key={i}><MsgText t={t} m={m} /></li>)}
                          </ul>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
          <Section title={t('ui.sec.persist_title', { count: r.persistence.length })} hint={t('ui.sec.persist_hint')}>
            {r.persistenceStatus.startup !== 'ok' ? <p><Missing t={t} status={r.persistenceStatus.startup} /> {t('ui.sec.startup')}</p> : null}
            {r.persistenceStatus.tasks !== 'ok' ? <p><Missing t={t} status={r.persistenceStatus.tasks} /> {t('ui.sec.tasks')}</p> : null}
            {r.persistence.length === 0 ? <p>{t('ui.sec.persist_none')}</p> : null}
            <PersistenceList t={t} items={r.persistence.filter((x) => x.status === 'review')} />
            {excluded.length ? <p class="hint">{t('risk.excluded.signed_in_protected')}</p> : null}
            <PersistenceList t={t} items={excluded} />
          </Section>
          <Section title={t('ui.sec.checked_title')} hint={t('ui.sec.checked_hint')}>
            <table class="d">
              <thead>
                <tr>
                  <th scope="col">{t('ui.sec.checked_col_indicator')}</th>
                  <th scope="col">{t('ui.sec.checked_col_how')}</th>
                  <th scope="col">{t('ui.sec.checked_col_count')}</th>
                </tr>
              </thead>
              <tbody>
                {INDICATORS.map((k) => (
                  <tr key={k}>
                    <th scope="row">{t(`ui.sec.indicator.${k}`)}</th>
                    <td class="hint">{t(`ui.sec.indicator_how.${k}`)}</td>
                    <td><MsgText t={t} m={r.coverageMessages[k]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p class="hint">{t('ui.sec.checked_note')}</p>
          </Section>
        </>
      )}
      <Section title={t('ui.sec.limits_title')}>
        <Alert tone="warn" title={t('ui.sec.limits_not_av_title')}>{t('risk.note.not_antivirus')}</Alert>
        <ul class="up">
          {['browser', 'injection', 'rootkit', 'sample', 'false_positives', 'signature_budget'].map((k) => (
            <li key={k}><b>{t(`ui.sec.limits.${k}_title`)}</b> {t(`ui.sec.limits.${k}`)}</li>
          ))}
        </ul>
      </Section>
      <Section title={t('ui.sec.steps_title')}>
        <ol class="up">
          {['dont_delete', 'second_opinion', 'parent', 'offline', 'second_engine', 'browser_ext', 'passwords'].map((k) => (
            <li key={k}><b>{t(`ui.sec.steps.${k}_title`)}</b> {t(`ui.sec.steps.${k}`)}</li>
          ))}
        </ol>
        <p class="hint">{t('ui.sec.steps_compare')}</p>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- age

export function Age({ t, p }: TabProps) {
  if (isErr(p.age)) return <SectionFailed t={t} />;
  const a = p.age;
  const cpu = a.cpu;
  const raw = cpu.raw;
  const years = a.ageMonths !== null ? Math.floor(a.ageMonths / 12) : null;
  return (
    <>
      <Section title={t('ui.age.platform_title')}>
        {a.status === 'ok' ? (
          <KV rows={[
            [t('ui.age.date'), a.date],
            [t('ui.age.years'), years !== null ? t('ui.age.years_value', { years, months: (a.ageMonths ?? 0) % 12 }) : t('ui.status.unknown')],
            [t('ui.age.basis'), t(`ui.age.basis_${a.basis}`)],
            [t('ui.age.confidence'), t(`ui.age.confidence_${a.confidence}`)],
          ]} />
        ) : <p>{t('ui.age.unknown')}</p>}
      </Section>
      <Section title={t('ui.age.cpu_title')}>
        <KV rows={[
          [t('ui.age.cpu_name'), <><Sys text={raw || t('ui.status.unavailable')} /> {raw ? <CopyButton t={t} label={t('ui.copy.cpu_name')} text={() => cpu.clean || raw} /> : null}</>],
          ...(cpu.status === 'ok'
            ? ([
                [t('ui.age.codename'), <Sys text={`${cpu.record.vendor} ${cpu.record.family} (${cpu.record.codename})`} />],
                [t('ui.age.cpu_date'), t(`ui.age.date_basis_${cpu.dateBasis}`, { date: cpu.effectiveDate })],
                [t('ui.age.launch'), cpu.record.launchDate],
                [t('ui.age.tier'), t(`ui.cpu_tier.${cpu.tier}`)],
              ] as Array<[string, preact.ComponentChildren]>)
            : ([[t('ui.age.match'), t(`ui.age.no_match_${cpu.reason}`)]] as Array<[string, preact.ComponentChildren]>)),
        ]} />
        {cpu.status === 'ok' && cpu.record.notes.length ? (
          <ul class="up">
            {cpu.record.notes.map((k) => <li key={k}>{t(`notes.${k}`)}</li>)}
          </ul>
        ) : null}
      </Section>
      <Section title={t('ui.age.rest_title')}>
        <KV rows={[
          [t('ui.age.bios_date'), a.biosDate ?? str(field(p.normalized.snapshot, 'system', 'biosReleaseDate').value) ?? t('ui.status.unavailable')],
          [t('ui.age.install_date'), a.installDate ?? str(field(p.normalized.snapshot, 'system', 'installDate').value) ?? t('ui.status.unavailable')],
        ]} />
        <p class="hint">{t('ui.age.why_cores')}</p>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- AI

export function Ai({ t, p }: TabProps) {
  if (isErr(p.ai) || p.ai.status !== 'ok') return <SectionFailed t={t} />;
  const a = p.ai;
  const mm = a.modelMemory;
  return (
    <>
      <Section title={t('ui.ai.tiers_title')} hint={t('ui.ai.tiers_hint')}>
        {a.tiers.map((tier) => (
          <div class="ai-tier" key={tier.key}>
            <div class="ai-body">
              <b>{t(`ui.ai.tier.${tier.key}`)}</b>{' '}
              {tier.status === 'ok' ? <Tag tone={LEVEL_TONE[tier.level]}>{t(`ui.level.${tier.level}`)}</Tag> : <Missing t={t} status={tier.status} />}
              <p><MsgText t={t} m={tier.message} /></p>
            </div>
          </div>
        ))}
      </Section>
      <Section title={t('ui.ai.memory_title')}>
        <p>{mm.status === 'ok' ? t(`ui.ai.memory_${mm.mode}`, { gb: mm.gb }) : <><Missing t={t} status={mm.status} /> {t(`ai.tier.local.${mm.reason}`)}</>}</p>
        <table class="d">
          <thead><tr><th scope="col">{t('ui.ai.col.model')}</th><th scope="col">{t('ui.ai.col.memory')}</th><th scope="col">{t('ui.ai.col.fits')}</th></tr></thead>
          <tbody>
            {a.modelSizes.map((m) => (
              <tr key={m.key}>
                <td>{t(`ai.model_size.${m.key}`)}</td>
                <td>{t('ui.unit.gb', { n: m.memoryGB })}</td>
                <td>{m.fits === null ? '-' : <Tag tone={m.fits ? 'ok' : 'mut'}>{t(m.fits ? 'ui.ai.fits_yes' : 'ui.ai.fits_no')}</Tag>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title={t('ui.ai.npu_title')}>
        <KV rows={[
          [t('ui.ai.npu_devices'), a.npu.devices === null ? <Missing t={t} status={a.npu.devicesStatus} /> : a.npu.devices.length ? a.npu.devices.map((d, i) => <div key={i}><Sys text={d} /></div>) : t('ui.card.npu_none')],
          [t('ui.ai.npu_tops'), a.npu.tops !== null ? t('ui.unit.tops', { n: a.npu.tops }) : t('ui.status.unknown')],
          [t('ui.ai.copilot_plus'), a.npu.copilotPlus === null ? t('ui.status.unknown') : t(a.npu.copilotPlus ? 'ui.yes' : 'ui.no')],
        ]} />
        <p class="hint">{t('ui.ai.copilot_min', { tops: a.npu.copilotPlusMinTops })}</p>
      </Section>
      <Section title={t('ui.ai.notes_title')}>
        <ul class="up">{a.notes.map((m, i) => <li key={i}><MsgText t={t} m={m} /></li>)}</ul>
      </Section>
    </>
  );
}
