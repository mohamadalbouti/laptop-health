// Programs, background, hardware, storage, battery.

import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Bar, KV, Missing, MsgText, Section, Sys } from '../components.tsx';
import { safeText } from '../../engine/safe-text.ts';
import type { T } from '../i18n.ts';
import { field, GB, list, num, processes, round1, str, type ProcRow, type Shown } from '../view.ts';
import { AccessNote } from './main.tsx';
import { isErr, type TabProps } from './shared.ts';

/** A field's value in words, or why it is missing. */
function val(t: T, f: Shown, show: (v: unknown) => ComponentChildren = (v) => <Sys text={String(v)} />): ComponentChildren {
  if (f.status !== 'ok') return <Missing t={t} status={f.status} />;
  if (f.value === null || f.value === undefined || f.value === '') return t('ui.status.unavailable');
  return show(f.value);
}
const gbOf = (t: T) => (v: unknown) => (typeof v === 'number' ? t('ui.unit.gb', { n: round1(v / GB) }) : '-');
const yesNo = (t: T) => (v: unknown) => t(v === true ? 'ui.yes' : 'ui.no');

function ProcTable({ t, rows }: { t: T; rows: ProcRow[] }) {
  return (
    <div class="scroll">
      <table class="d">
        <thead>
          <tr>
            <th scope="col">{t('ui.apps.col.program')}</th>
            <th scope="col">{t('ui.apps.col.ram')}</th>
            <th scope="col">{t('ui.apps.col.cpu')}</th>
            <th scope="col">{t('ui.apps.col.io')}</th>
            <th scope="col">{t('ui.apps.col.window')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.pid}>
              <td>
                <b><Sys text={r.name} /></b>
                {r.description ? <div><Sys mono text={r.description} /></div> : null}
              </td>
              <td>{r.ramMB !== null ? t('ui.unit.mb', { n: r.ramMB }) : '-'}</td>
              <td>{r.cpuPct !== null ? t('ui.unit.pct', { n: r.cpuPct }) : '-'}</td>
              <td>{r.ioMBs !== null ? t('ui.unit.mbs', { n: r.ioMBs }) : '-'}</td>
              <td>{r.visible === null ? '-' : t(r.visible ? 'ui.apps.window_yes' : 'ui.apps.window_no')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Apps({ t, p }: TabProps) {
  const procs = processes(p.normalized.snapshot);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const rows = needle ? procs.rows.filter((r) => r.name.toLowerCase().includes(needle)) : procs.rows;
  return (
    <Section title={t('ui.apps.title', { count: procs.rows.length })} hint={procs.sampleSec !== null ? t('ui.overview.sample', { sec: procs.sampleSec }) : undefined}>
      {procs.status !== 'ok' ? <p><Missing t={t} status={procs.status} /> {t('ui.apps.unavailable')}</p> : (
        <>
          <div class="ctrl">
            <input type="search" value={q} placeholder={t('ui.apps.filter')} aria-label={t('ui.apps.filter')} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          </div>
          <ProcTable t={t} rows={rows} />
        </>
      )}
    </Section>
  );
}

/** A scheduled task's actions, each as the one line shown. */
const taskActions = (e: Record<string, unknown>): string[] =>
  (Array.isArray(e.actions) ? e.actions : []).map((a) => `${str((a as Record<string, unknown> | null)?.execute) ?? ''} ${str((a as Record<string, unknown> | null)?.arguments) ?? ''}`);

export function Background({ t, p }: TabProps) {
  const s = p.normalized.snapshot;
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  // Matched against the text as shown: safeText drops hidden characters, so
  // a name cannot dodge the search with one.
  const hit = (...texts: unknown[]) => needle === '' || texts.some((x) => safeText(x).toLowerCase().includes(needle));
  const procs = processes(s);
  const bgAll = procs.rows.filter((r) => r.visible === false);
  const bg = bgAll.filter((r) => hit(r.name, r.description));
  const only = (l: ReturnType<typeof list>, texts: (e: Record<string, unknown>) => unknown[]) => ({ ...l, total: l.items.length, items: l.items.filter((e) => hit(...texts(e))) });
  const startup = only(list(s, 'autostart', 'startupEntries'), (e) => [e.name, e.command]);
  const tasks = only(list(s, 'autostart', 'scheduledTasks'), (e) => [e.name, e.path, ...taskActions(e)]);
  const services = only(list(s, 'autostart', 'services'), (e) => [e.displayName, e.name, e.pathName]);
  const none = (total: number) => <p>{t(total > 0 ? 'ui.bg.no_match' : 'ui.bg.none')}</p>;
  return (
    <>
      <div class="ctrl">
        <input type="search" value={q} placeholder={t('ui.bg.filter')} aria-label={t('ui.bg.filter')} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
      </div>
      <Section title={t('ui.bg.procs_title', { count: bg.length })} hint={t('ui.bg.procs_hint')}>
        {procs.status !== 'ok' ? <Missing t={t} status={procs.status} /> : bg.length ? <ProcTable t={t} rows={bg} /> : none(bgAll.length)}
      </Section>
      <Section title={t('ui.bg.startup_title', { count: startup.items.length })}>
        {startup.status !== 'ok' ? <Missing t={t} status={startup.status} /> : startup.items.length === 0 ? none(startup.total) : (
          <ul class="plist">
            {startup.items.map((e, i) => (
              <li key={i}><b><Sys text={e.name} /></b> <span class="hint">{t(`ui.bg.location.${str(e.location) ?? 'other'}`)}</span><div><Sys mono text={e.command} /></div></li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('ui.bg.tasks_title', { count: tasks.items.length })} hint={t('ui.bg.tasks_hint')}>
        {tasks.status !== 'ok' ? <Missing t={t} status={tasks.status} /> : tasks.items.length === 0 ? none(tasks.total) : (
          <ul class="plist">
            {tasks.items.map((e, i) => (
              <li key={i}>
                <b><Sys text={e.name} /></b> <Sys mono text={e.path} /> <span class="hint"><Sys text={e.state} /></span>
                {taskActions(e).map((a, j) => <div key={j}><Sys mono text={a} /></div>)}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('ui.bg.services_title', { count: services.items.length })}>
        {services.status !== 'ok' ? <Missing t={t} status={services.status} /> : services.items.length === 0 ? none(services.total) : (
          <ul class="plist">
            {services.items.map((e, i) => (
              <li key={i}><b><Sys text={e.displayName ?? e.name} /></b> <span class="hint"><Sys text={`${str(e.startMode) ?? ''} · ${str(e.state) ?? ''}`} /></span><div><Sys mono text={e.pathName ?? ''} /></div></li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

export function Hardware({ t, p, onUnlock, storeEdition, round }: TabProps) {
  const s = p.normalized.snapshot;
  const f = (...path: string[]) => field(s, ...path);
  const facts = isErr(p.facts) ? null : p.facts;
  const modules = list(s, 'memory', 'modules');
  const gpus = list(s, 'gpus');
  const tpmMissing = ['present', 'enabled'].some((k) => f('tpm', k).status === 'needs_admin');
  const noTpm = f('tpm', 'present').value === false;
  return (
    <>
      <Section title={t('ui.hw.cpu')}>
        <KV rows={[
          [t('ui.hw.name'), val(t, f('cpu', 'name'))],
          [t('ui.hw.cores'), val(t, f('cpu', 'cores'), (v) => t.num(Number(v)))],
          [t('ui.hw.threads'), val(t, f('cpu', 'threads'), (v) => t.num(Number(v)))],
          [t('ui.hw.max_clock'), val(t, f('cpu', 'maxClockMHz'), (v) => t('ui.unit.mhz', { n: Number(v) }))],
          [t('ui.hw.l3'), val(t, f('cpu', 'l3CacheKB'), (v) => t('ui.unit.mb', { n: round1(Number(v) / 1024) }))],
          [t('ui.hw.virt_fw'), val(t, f('cpu', 'virtualizationFirmwareEnabled'), yesNo(t))],
          [t('ui.hw.hypervisor'), val(t, f('cpu', 'hypervisorPresent'), yesNo(t))],
        ]} />
      </Section>
      <Section title={t('ui.hw.memory')}>
        <KV rows={[
          [t('ui.hw.total_visible'), val(t, f('memory', 'totalVisibleBytes'), gbOf(t))],
          [t('ui.hw.available'), val(t, f('memory', 'availableBytes'), gbOf(t))],
          [t('ui.hw.mem_type'), facts && facts.memoryType.status === 'ok' ? <Sys text={facts.memoryType.name} /> : t('ui.status.unknown')],
          [t('ui.hw.soldered'), facts && facts.memorySoldered.status === 'ok' ? t(`ui.hw.soldered_${facts.memorySoldered.value}`) : <Missing t={t} status={facts?.memorySoldered.status ?? 'unavailable'} />],
          [t('ui.hw.slots'), val(t, f('memory', 'arraySlots'), (v) => t.num(Number(v)))],
        ]} />
        {modules.status !== 'ok' ? <Missing t={t} status={modules.status} /> : (
          <table class="d">
            <thead><tr><th scope="col">{t('ui.hw.slot')}</th><th scope="col">{t('ui.hw.size')}</th><th scope="col">{t('ui.hw.speed')}</th><th scope="col">{t('ui.hw.maker')}</th></tr></thead>
            <tbody>
              {modules.items.map((m, i) => (
                <tr key={i}>
                  <td><Sys text={m.slot ?? '-'} /></td>
                  <td>{num(m.capacityBytes) !== null ? t('ui.unit.gb', { n: round1((num(m.capacityBytes) ?? 0) / GB) }) : '-'}</td>
                  <td>{num(m.configuredSpeedMTs) !== null ? t('ui.unit.mts', { n: num(m.configuredSpeedMTs) ?? 0 }) : '-'}</td>
                  <td><Sys text={`${str(m.manufacturer) ?? ''} ${str(m.partNumber) ?? ''}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title={t('ui.hw.gpu')}>
        {gpus.status !== 'ok' ? <Missing t={t} status={gpus.status} /> : gpus.items.length === 0 ? <p>{t('ui.status.unavailable')}</p> : (
          <table class="d">
            <thead><tr><th scope="col">{t('ui.hw.name')}</th><th scope="col">{t('ui.hw.vram')}</th><th scope="col">{t('ui.hw.driver')}</th><th scope="col">{t('ui.hw.display')}</th></tr></thead>
            <tbody>
              {gpus.items.map((g, i) => (
                <tr key={i}>
                  <td><Sys text={g.name} /></td>
                  <td>{num(g.dedicatedVideoMemoryBytes) !== null ? t('ui.unit.gb', { n: round1((num(g.dedicatedVideoMemoryBytes) ?? 0) / GB) }) : '-'}</td>
                  <td><Sys text={`${str(g.driverVersion) ?? ''} ${str(g.driverDate) ?? ''}`} /></td>
                  <td>{num(g.horizontalResolution) ? t('ui.hw.resolution', { w: num(g.horizontalResolution) ?? 0, h: num(g.verticalResolution) ?? 0, hz: num(g.refreshRateHz) ?? 0 }) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title={t('ui.hw.system')}>
        <KV rows={[
          [t('ui.hw.os'), val(t, f('system', 'osCaption'))],
          [t('ui.hw.os_build'), val(t, f('system', 'osBuild'))],
          [t('ui.hw.maker_model'), <>{val(t, f('system', 'systemManufacturer'))} {val(t, f('system', 'systemModel'))}</>],
          [t('ui.hw.board'), val(t, f('system', 'motherboard'))],
          [t('ui.hw.bios'), <>{val(t, f('system', 'biosVendor'))} {val(t, f('system', 'biosVersion'))} {val(t, f('system', 'biosReleaseDate'))}</>],
          [t('ui.hw.uptime'), val(t, f('system', 'uptimeHours'), (v) => t('ui.unit.hours', { n: round1(Number(v)) }))],
        ]} />
      </Section>
      <Section title={t('ui.hw.tpm')}>
        {tpmMissing && round.kind === 'standard' ? <AccessNote t={t} onUnlock={onUnlock} storeEdition={storeEdition} text={t('ui.hw.tpm_needs_admin')} /> : null}
        <KV rows={[
          [t('ui.hw.tpm_present'), val(t, f('tpm', 'present'), yesNo(t))],
          [t('ui.hw.tpm_enabled'), val(t, f('tpm', 'enabled'), yesNo(t))],
          [t('ui.hw.tpm_version'), val(t, f('tpm', 'specVersion'))],
        ]} />
        {noTpm ? <p class="hint">{t('ui.hw.tpm_none')}</p> : null}
      </Section>
    </>
  );
}

const MEDIA = new Set([0, 3, 4, 5]);
const BUS = new Set([1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18]);

export function Storage({ t, p, onUnlock, storeEdition, round }: TabProps) {
  const s = p.normalized.snapshot;
  const disks = list(s, 'disks');
  const volumes = list(s, 'volumes');
  const anyAdmin = disks.items.some((d) => field(d, 'wearPct').status === 'needs_admin');
  return (
    <>
      {anyAdmin && round.kind === 'standard' ? <AccessNote t={t} onUnlock={onUnlock} storeEdition={storeEdition} text={t('ui.storage.needs_admin')} /> : null}
      <Section title={t('ui.storage.disks')}>
        {disks.status !== 'ok' ? <Missing t={t} status={disks.status} /> : disks.items.length === 0 ? <p>{t('ui.status.unavailable')}</p> : (
          <div class="scroll">
            <table class="d">
              <thead><tr>
                <th scope="col">{t('ui.hw.name')}</th><th scope="col">{t('ui.storage.kind')}</th><th scope="col">{t('ui.hw.size')}</th>
                <th scope="col">{t('ui.storage.health')}</th><th scope="col">{t('ui.storage.wear')}</th><th scope="col">{t('ui.storage.temp')}</th><th scope="col">{t('ui.storage.hours')}</th><th scope="col">{t('ui.storage.media_errors')}</th>
              </tr></thead>
              <tbody>
                {disks.items.map((d, i) => {
                  const media = num(d.mediaType);
                  const bus = num(d.busType);
                  const health = num(d.healthStatus);
                  return (
                    <tr key={i}>
                      <td><Sys text={d.friendlyName} /></td>
                      <td>{media !== null && MEDIA.has(media) ? t(`ui.storage.media_${media}`) : '-'} · {bus !== null && BUS.has(bus) ? t(`ui.storage.bus_${bus}`) : '-'}</td>
                      <td>{num(d.sizeBytes) !== null ? t('ui.unit.gb', { n: Math.round((num(d.sizeBytes) ?? 0) / GB) }) : '-'}</td>
                      <td>{health !== null && [0, 1, 2, 5].includes(health) ? t(`ui.storage.health_${health}`) : '-'}</td>
                      <td>{val(t, field(d, 'wearPct'), (v) => t('ui.unit.pct', { n: Number(v) }))}</td>
                      <td>{val(t, field(d, 'temperatureC'), (v) => t('ui.unit.celsius', { n: Number(v) }))}</td>
                      <td>{val(t, field(d, 'powerOnHours'), (v) => t.num(Number(v), 0))}</td>
                      <td>{val(t, field(d, 'mediaErrorsTotal'), (v) => t.num(Number(v), 0))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title={t('ui.storage.volumes')}>
        {volumes.status !== 'ok' ? <Missing t={t} status={volumes.status} /> : volumes.items.length === 0 ? <p>{t('ui.status.unavailable')}</p> : (
          volumes.items.map((v, i) => {
            const size = num(v.sizeBytes);
            const free = num(v.freeBytes);
            const used = size && free !== null ? round1(((size - free) / size) * 100) : null;
            return (
              <div class="vol" key={i}>
                <div class="row">
                  <b><MsgText t={t} m={{ key: 'ui.storage.drive', params: { drive: str(v.deviceId) ?? '' } }} /> <Sys text={v.label} /></b>
                  <span>{size !== null && free !== null ? t('ui.storage.free_of', { free: round1(free / GB), size: round1(size / GB) }) : '-'}</span>
                </div>
                <Bar value={used} />
              </div>
            );
          })
        )}
      </Section>
    </>
  );
}

export function Battery({ t, p }: TabProps) {
  const s = p.normalized.snapshot;
  const f = (k: string) => field(s, 'battery', k);
  const facts = isErr(p.facts) ? null : p.facts;
  const present = f('present');
  if (present.status === 'ok' && present.value === false) {
    return <Section title={t('ui.battery.title')}><p>{t('ui.battery.none')}</p></Section>;
  }
  const health = facts?.batteryHealthPct.status === 'ok' ? facts.batteryHealthPct.value : null;
  return (
    <Section title={t('ui.battery.title')}>
      <KV rows={[
        [t('ui.battery.present'), val(t, present, yesNo(t))],
        [t('ui.battery.name'), val(t, f('name'))],
        [t('ui.battery.charge'), val(t, f('chargePct'), (v) => t('ui.unit.pct', { n: Number(v) }))],
        [t('ui.battery.design'), val(t, f('designCapacityMWh'), (v) => t('ui.unit.mwh', { n: Number(v) }))],
        [t('ui.battery.full'), val(t, f('fullChargeCapacityMWh'), (v) => t('ui.unit.mwh', { n: Number(v) }))],
        [t('ui.battery.health'), health !== null ? t('ui.unit.pct', { n: health }) : <Missing t={t} status={facts?.batteryHealthPct.status ?? 'unavailable'} />],
        [t('ui.battery.cycles'), val(t, f('cycleCount'), (v) => t.num(Number(v), 0))],
      ]} />
      {health !== null ? <Bar value={health} /> : null}
      <p class="hint">{t('ui.battery.health_hint')}</p>
    </Section>
  );
}
