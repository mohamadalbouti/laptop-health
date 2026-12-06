// Upgrade & buying, Diagnostics.

import { diagnosticsReport } from '../../engine/diagnostics.ts';
import { FIELD_STATUSES } from '../../../schema/src/field.ts';
import { Alert, CopyButton, KV, Section, MsgText, Sys, Tag, type Tone } from '../components.tsx';
import { APP_VERSION } from '../version.ts';
import { isErr, type TabProps } from './shared.ts';

const CEILING_TONE: Record<string, Tone> = { worth: 'ok', limited: 'warn', not_worth: 'bad', unknown: 'mut' };

export function Upgrade({ t, e }: TabProps) {
  const r = e.recommendations;
  if (isErr(r) || r.status !== 'ok') return <Alert tone="warn" title={t('ui.tab.failed_title')}>{t('ui.tab.section_error')}</Alert>;
  const sh = r.shopping;
  return (
    <>
      <Section title={t('ui.upgrade.inside_title')}>
        <Alert tone={CEILING_TONE[r.ceiling.level] ?? 'mut'}><MsgText t={t} m={r.ceiling.message} /></Alert>
        {r.inside.length ? <ul class="up">{r.inside.map((m, i) => <li key={i}><MsgText t={t} m={m} /></li>)}</ul> : <p>{t('ui.upgrade.inside_none')}</p>}
      </Section>
      <Section title={t('ui.upgrade.free_title')}>
        <ul class="up">{r.freeFixes.map((m, i) => <li key={i}><MsgText t={t} m={m} /></li>)}</ul>
      </Section>
      <Section title={t('ui.upgrade.spec_title')} hint={t('ui.upgrade.spec_hint')}>
        {sh ? (
          <KV rows={[
            [t('ui.upgrade.ram'), t('ui.upgrade.ram_value', { gb: sh.ramGB })],
            [t('ui.upgrade.storage'), t('ui.upgrade.storage_value', { gb: sh.storageGB })],
            [t('ui.upgrade.cpu'), sh.cpuNotBeforeYear !== null ? t('ui.upgrade.cpu_value', { year: sh.cpuNotBeforeYear }) : t('ui.status.unknown')],
            [t('ui.upgrade.gpu'), sh.dedicatedGpu ? (sh.vramGB !== null ? t('ui.upgrade.gpu_vram', { gb: sh.vramGB }) : t('ui.upgrade.gpu_yes')) : t('ui.upgrade.gpu_no')],
            [t('ui.upgrade.virt'), t(sh.virtualization ? 'ui.upgrade.virt_yes' : 'ui.upgrade.virt_no')],
          ]} />
        ) : <p>{t('ui.status.unknown')}</p>}
      </Section>
      <Section title={t('ui.upgrade.tiers_title')} hint={t('ui.upgrade.tiers_hint', { date: r.tiersReviewedAt })}>
        <p class="hint basis">{t('ui.upgrade.tiers_basis')}</p>
        <div class="grid tiers">
          {r.tiers.map((tier) => (
            <div class={`card${tier.key === r.recommendedTier ? ' rec' : ''}`} key={tier.key}>
              <div class="lbl">
                {t(`ui.upgrade.tier.${tier.key}`)} {tier.key === r.recommendedTier ? <Tag tone="acc">{t('ui.upgrade.recommended')}</Tag> : null}
              </div>
              <div class="val">{tier.price.max === null ? t('ui.upgrade.price_from', { min: tier.price.min, currency: r.currency }) : t('ui.upgrade.price', { min: tier.price.min, max: tier.price.max, currency: r.currency })}</div>
              <p class="note">{t(`reco.tier.${tier.key}.fit`)}</p>
              <KV stack rows={[
                [t('ui.upgrade.cpu'), <Sys text={tier.cpuExamples.join(' · ')} />],
                [t('ui.upgrade.ram'), tier.ramGB.min === tier.ramGB.max ? t('ui.unit.gb', { n: tier.ramGB.min }) : t('ui.upgrade.range_gb', { min: tier.ramGB.min, max: tier.ramGB.max })],
                [t('ui.upgrade.storage'), t('ui.unit.gb', { n: tier.storageGB })],
                [t('ui.upgrade.gpu'), <>{t(`reco.gpu.${tier.gpu}`)}{tier.gpuExamples.length ? <> (<Sys text={tier.gpuExamples.join(' · ')} />)</> : null}</>],
                [t('ui.upgrade.families'), <Sys text={tier.deviceFamilies.join(' · ')} />],
              ]} />
            </div>
          ))}
        </div>
        <p class="hint">{t('ui.upgrade.families_hint')}</p>
      </Section>
    </>
  );
}

export function Diagnostics({ t, p, round }: TabProps) {
  if (isErr(p.diagnostics)) return <Alert tone="warn" title={t('ui.tab.failed_title')}>{t('ui.tab.section_error')}</Alert>;
  const d = p.diagnostics;
  return (
    <>
      <Section title={t('ui.diag.summary_title')}>
        <div class="ctrl">
          {FIELD_STATUSES.map((s) => (
            <Tag key={s} tone={s === 'ok' ? 'ok' : s === 'needs_admin' ? 'acc' : s === 'parse_failed' ? 'warn' : 'mut'}>
              {t(`diag.status.${s}`)}: {t.num(d.counts[s], 0)}
            </Tag>
          ))}
        </div>
        <KV rows={[
          [t('ui.diag.time_to_result'), round.timeToResultMs !== null ? t('ui.unit.seconds', { n: Math.round(round.timeToResultMs / 100) / 10 }) : '-'],
          [t('ui.diag.collect_total'), d.totalMs !== null ? t('ui.unit.seconds', { n: Math.round(d.totalMs / 100) / 10 }) : '-'],
          [t('ui.diag.collector'), <Sys text={`${d.collector.name} ${d.collector.version}`} />],
          [t('ui.diag.elevated'), d.collector.elevated === null ? '-' : t(d.collector.elevated ? 'ui.yes' : 'ui.no')],
          [t('ui.diag.schema'), `${d.schema.received ?? '-'} / ${d.schema.supported} (${t(`ui.diag.compat.${d.schema.compatibility}`)})`],
        ]} />
        {d.notes.map((m, i) => <p class="hint" key={i}><MsgText t={t} m={m} /></p>)}
        <CopyButton t={t} label={t('ui.copy.diag_report')} text={() => diagnosticsReport(d, t, APP_VERSION)} />
        <p class="hint">{t('ui.diag.copy_hint')}</p>
      </Section>
      <Section title={t('ui.diag.stages_title')} hint={t('ui.diag.stages_hint')}>
        {d.stages.length ? (
          <table class="d">
            <tbody>{d.stages.map((s, i) => <tr key={i}><td><Sys text={s.stage} /></td><td>{t('ui.unit.ms', { n: s.ms })}</td></tr>)}</tbody>
          </table>
        ) : <p>{t(`diag.status.${d.stagesStatus}`)}</p>}
      </Section>
      {d.derived.length ? (
        <Section title={t('ui.diag.derived_title')}>
          <table class="d">
            <thead><tr><th scope="col">{t('ui.diag.col.result')}</th><th scope="col">{t('ui.diag.col.source')}</th><th scope="col">{t('ui.diag.col.status')}</th><th scope="col">{t('ui.diag.col.value')}</th></tr></thead>
            <tbody>
              {d.derived.map((r) => (
                <tr key={r.key}>
                  <td>{t(`ui.diag.derived.${r.key}`)}</td>
                  <td><Sys mono text={r.source} /></td>
                  <td>{t(r.status === 'error' ? 'ui.diag.status_error' : `diag.status.${r.status}`)}</td>
                  <td>{r.value.kind === 'value' ? <Sys text={r.value.text} /> : r.value.kind === 'list' ? t('diag.value.items', { count: r.value.count }) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}
      <Section title={t('ui.diag.fields_title', { count: d.rows.length })}>
        <div class="scroll tall">
          <table class="d">
            <thead><tr><th scope="col">{t('ui.diag.col.field')}</th><th scope="col">{t('ui.diag.col.source')}</th><th scope="col">{t('ui.diag.col.status')}</th><th scope="col">{t('ui.diag.col.value')}</th></tr></thead>
            <tbody>
              {d.rows.map((r) => (
                <tr key={r.path} class={`st-${r.status}`}>
                  <td><Sys mono text={r.path} /></td>
                  <td><Sys mono text={r.source} /></td>
                  <td>{t(`diag.status.${r.status}`)}</td>
                  <td>{r.value.kind === 'value' ? <Sys text={r.value.text} /> : r.value.kind === 'list' ? t('diag.value.items', { count: r.value.count }) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      {d.issues.length ? (
        <Section title={t('ui.diag.issues_title', { count: d.issues.length })}>
          <ul class="plist">{d.issues.map((i, k) => <li key={k}><Sys mono text={i.path} /> <Tag tone="warn"><Sys text={i.code} /></Tag> <Sys text={i.detail} /></li>)}</ul>
        </Section>
      ) : null}
      {d.sectionErrors.length ? <Alert tone="warn" title={t('ui.diag.section_errors')}><Sys text={d.sectionErrors.join(', ')} /></Alert> : null}
    </>
  );
}
