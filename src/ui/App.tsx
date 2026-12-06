// The app (ADR 0014). Flow:
//   open -> read prefs -> standard scan starts by itself (§A.9) with the
//   progress screen -> prepare() -> results. Unlock is an explicit button
//   after that, and starts a whole new round (§D.8). "Scan again" is always
//   a standard round (§C.3): no UAC without an Unlock click.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { evaluate, prepare, type Prepared } from '../engine/analyze.ts';
import { historyRecord } from '../engine/history.ts';
import { Boundary } from './components.tsx';
import { cmdError, DEFAULT_PREFS, type AppInfo, type Bridge, type Prefs, type UnlockOutcome } from './bridge.ts';
import { setIsolation } from './bidi.ts';
import { applyLang, LANGS, translator, withoutUnlock, type Lang, type T } from './i18n.ts';
import { applyProgress, finishedCount, STAGES, type ProgressMap } from './progress.ts';
import { applyTheme, THEMES, type Theme } from './theme.ts';
import { Licenses } from './Licenses.tsx';
import { VerdictBox } from './Verdict.tsx';
import { APP_VERSION } from './version.ts';
import { Age, Ai, Overview, Security } from './tabs/main.tsx';
import { Apps, Background, Battery, Hardware, Storage } from './tabs/details.tsx';
import { Diagnostics, Upgrade } from './tabs/report.tsx';
import { TAB_KEYS, type RoundInfo, type TabKey, type TabProps } from './tabs/shared.ts';

const TABS: Record<TabKey, (p: TabProps) => preact.JSX.Element> = {
  overview: Overview, sec: Security, age: Age, ai: Ai, apps: Apps, bg: Background,
  hw: Hardware, storage: Storage, battery: Battery, upgrade: Upgrade, diagnostics: Diagnostics,
};

type Phase =
  | { kind: 'scanning'; round: 'standard' | 'unlock'; progress: ProgressMap }
  | { kind: 'ready' }
  | { kind: 'failed'; code: string };

interface Result {
  prepared: Prepared;
  round: RoundInfo;
}

export interface AppProps {
  bridge: Bridge;
  /** Injected in tests. */
  now?: () => number;
}

function Progress({ t, round, progress }: { t: T; round: 'standard' | 'unlock'; progress: ProgressMap }) {
  const done = finishedCount(progress);
  return (
    <section class="progress" aria-live="polite" aria-busy="true">
      <h2>{t(round === 'unlock' ? 'ui.progress.title_unlock' : 'ui.progress.title')}</h2>
      <p class="hint">{t('ui.progress.count', { done, total: STAGES.length })}</p>
      <progress max={STAGES.length} value={done} />
      <ul class="stages">
        {STAGES.filter((s) => progress[s] !== undefined).map((s) => (
          <li key={s} class={`ps-${progress[s]}`}>
            {t(`ui.progress.stage.${s}`)} <span class="hint">{t(`ui.progress.state.${progress[s]}`)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Theme and language, always visible in the toolbar: no menu to open. */
function Switches({ t, prefs, onLang, onTheme }: {
  t: T; prefs: Prefs; onLang: (l: Lang) => void; onTheme: (th: Theme) => void;
}) {
  return (
    <>
      <div class="seg-wrap">
        <span class="seg-label" id="theme-label">{t('ui.settings.theme')}</span>
        <div class="seg" role="group" aria-labelledby="theme-label">
          {THEMES.map((th) => (
            <button type="button" key={th} class={th === prefs.theme ? 'on' : undefined} aria-pressed={th === prefs.theme}
              title={th === 'auto' ? t('ui.theme.auto_hint') : undefined} onClick={() => onTheme(th)}>
              {t(`ui.theme.${th}`)}
            </button>
          ))}
        </div>
      </div>
      <div class="seg" role="group" aria-label={t('ui.settings.language')}>
        {LANGS.map((l) => (
          <button type="button" key={l} class={l === prefs.lang ? 'on' : undefined} aria-pressed={l === prefs.lang} lang={l} onClick={() => onLang(l)}>
            {t(`ui.lang.${l}`)}
          </button>
        ))}
      </div>
    </>
  );
}

/** "Delete all data": away from the toolbar, in its own colour, asked first. */
function DeleteData({ t, onDelete }: { t: T; onDelete: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <section class="danger-zone" aria-label={t('ui.settings.data_title')}>
      <div>
        <b>{t('ui.settings.data_title')}</b>
        <p class="hint">{t('ui.settings.data_hint')}</p>
      </div>
      {!confirm ? (
        <button type="button" class="btn danger" onClick={() => setConfirm(true)}>{t('ui.settings.delete')}</button>
      ) : (
        <div class="confirm" role="alertdialog" aria-label={t('ui.settings.delete_confirm_title')}>
          <b>{t('ui.settings.delete_confirm_title')}</b>
          <p>{t('ui.settings.delete_confirm_body')}</p>
          <div class="ctrl">
            <button type="button" class="btn danger solid" onClick={() => { setConfirm(false); onDelete(); }}>
              {t('ui.settings.delete_yes')}
            </button>
            <button type="button" class="btn ghost" onClick={() => setConfirm(false)}>{t('ui.settings.delete_no')}</button>
          </div>
        </div>
      )}
    </section>
  );
}

export function App({ bridge, now = Date.now }: AppProps) {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'scanning', round: 'standard', progress: {} });
  const [result, setResult] = useState<Result | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  const [notice, setNotice] = useState<string | null>(null);
  const firstShown = useRef(false);
  // Before any child is built: Latin runs in Arabic text read in order.
  setIsolation(prefs.lang === 'ar');
  const t = useMemo(() => translator(prefs.lang), [prefs.lang]);

  useEffect(() => applyLang(prefs.lang), [prefs.lang]);
  useEffect(() => applyTheme(prefs.theme), [prefs.theme]);

  // Progress events, for the whole life of the app.
  useEffect(() => {
    let stop: (() => void) | null = null;
    let gone = false;
    void bridge.onProgress((e) => {
      setPhase((ph) => (ph.kind === 'scanning' ? { ...ph, progress: applyProgress(ph.progress, e) } : ph));
    }).then((f) => {
      if (gone) f();
      else stop = f;
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, [bridge]);

  const finish = (raw: unknown, kind: 'standard' | 'unlock', unlock: UnlockOutcome | null, appInfo: AppInfo | null) => {
    const prepared = prepare(raw);
    const timeToResultMs = !firstShown.current && appInfo && appInfo.startedMs > 0 ? Math.max(0, now() - appInfo.startedMs) : null;
    firstShown.current = true;
    setResult((old) => ({ prepared, round: { kind, unlock, timeToResultMs: timeToResultMs ?? old?.round.timeToResultMs ?? null } }));
    setPhase({ kind: 'ready' });
    // History: one line per real round (ADR 0007). The development fixture
    // is not this machine, so it is never recorded.
    if (unlock !== 'dev_fixture' && !appInfo?.elevated) {
      void bridge.appendHistory(historyRecord(prepared, kind === 'unlock' && unlock === 'ok')).catch(() => {});
    }
  };

  const scan = async (appInfo: AppInfo | null) => {
    setPhase({ kind: 'scanning', round: 'standard', progress: {} });
    try {
      finish(await bridge.collectStandard(), 'standard', null, appInfo);
    } catch (e) {
      setPhase({ kind: 'failed', code: cmdError(e) });
    }
  };

  const unlock = async () => {
    setPhase({ kind: 'scanning', round: 'unlock', progress: {} });
    try {
      const r = await bridge.unlock();
      finish(r.snapshot, 'unlock', r.unlock, info);
    } catch (e) {
      setPhase({ kind: 'failed', code: cmdError(e) });
    }
  };

  // Start: info and prefs, then the standard scan by itself.
  useEffect(() => {
    void (async () => {
      const [i, saved] = await Promise.all([
        bridge.appInfo().catch(() => null),
        bridge.readPrefs().catch(() => null),
      ]);
      setInfo(i);
      if (saved) setPrefs(saved);
      await scan(i);
    })();
    // Runs once per bridge: the scan must not restart on a re-render.
  }, [bridge]);

  const save = (next: Prefs) => {
    setPrefs(next);
    // Elevated, the app never touches its data folder (ADR 0014 §D).
    if (info?.elevated) return;
    void bridge.writePrefs(next).catch(() => setNotice('ui.notice.prefs_not_saved'));
  };

  const deleteAll = async () => {
    // Unreachable since ADR 0018 (an elevated app does not start); kept
    // with the Rust guard as defence in depth.
    if (info?.elevated) {
      setNotice('ui.notice.delete_failed');
      return;
    }
    try {
      await bridge.deleteAllData();
      setPrefs(DEFAULT_PREFS);
      setNotice('ui.notice.deleted');
    } catch {
      setNotice('ui.notice.delete_failed');
    }
  };

  const evaluated = useMemo(
    () => (result ? evaluate(result.prepared, prefs.profile, prefs.aiUsage) : null),
    [result, prefs.profile, prefs.aiUsage],
  );

  const scanning = phase.kind === 'scanning';
  const Pane = TABS[tab];
  const storeEdition = info?.packaged === true && !info.unlockAvailable;
  const canUnlock = !scanning && result !== null && result.round.kind === 'standard' && info?.unlockAvailable === true;

  return (
    <div class="wrap">
      <header class="top">
        <div>
          <h1>{t('app.title')}</h1>
        </div>
        <div class="actions">
          {canUnlock ? (
            <button type="button" class="btn" onClick={() => void unlock()}>{t('ui.unlock.button')}</button>
          ) : null}
          <button type="button" class="btn ghost" disabled={scanning} onClick={() => void scan(info)}>
            {t('ui.rescan')}
          </button>
          <Switches
            t={t}
            prefs={prefs}
            onLang={(l) => save({ ...prefs, lang: l })}
            onTheme={(th) => save({ ...prefs, theme: th })}
          />
        </div>
      </header>

      {notice ? (
        <div class="alert a-acc" role="status">
          {t(notice)} <button type="button" class="btn ghost" onClick={() => setNotice(null)}>{t('ui.notice.dismiss')}</button>
        </div>
      ) : null}

      {result?.round.unlock === 'dev_fixture' ? (
        <div class="alert a-warn dev" role="status"><b>{t('ui.unlock.dev_title')}</b>{t('ui.unlock.dev_body')}</div>
      ) : result?.round.unlock && result.round.unlock !== 'ok' ? (
        <div class="alert a-warn" role="status"><b>{t('ui.unlock.failed_title')}</b>{t(`ui.unlock.outcome.${result.round.unlock}`)}</div>
      ) : null}

      {phase.kind === 'scanning' ? <Progress t={t} round={phase.round} progress={phase.progress} /> : null}
      {phase.kind === 'failed' ? (
        <div class="alert a-bad" role="alert">
          <b>{t('ui.failed.title')}</b>{t(`ui.failed.${phase.code}`)}
          <div><button type="button" class="btn" onClick={() => void scan(info)}>{t('ui.rescan')}</button></div>
        </div>
      ) : null}

      {result && evaluated && !scanning ? (
        <>
          <Boundary t={t}>
            <VerdictBox
              t={t}
              evaluated={evaluated}
              onProfile={(k) => save({ ...prefs, profile: k })}
              onAi={(k) => save({ ...prefs, aiUsage: k })}
            />
          </Boundary>
          <nav class="tabs" role="tablist" aria-label={t('ui.tabs_label')}>
            {TAB_KEYS.map((k) => (
              <button type="button" role="tab" key={k} id={`tab-${k}`} aria-selected={k === tab} aria-controls="pane" class={k === tab ? 'on' : undefined} onClick={() => setTab(k)}>
                {t(`ui.tab.${k}`)}
              </button>
            ))}
          </nav>
          <div id="pane" role="tabpanel" aria-labelledby={`tab-${tab}`} class="pane">
            <Boundary t={t} key={`${tab}-${prefs.lang}`}>
              <Pane t={canUnlock ? t : withoutUnlock(t)} p={result.prepared} e={evaluated} round={result.round} onUnlock={canUnlock ? () => void unlock() : null} storeEdition={storeEdition} goTo={setTab} />
            </Boundary>
          </div>
        </>
      ) : null}
      <DeleteData t={t} onDelete={() => void deleteAll()} />
      <footer>{t('ui.footer')}</footer>
      <p class="app-footer">{t('ui.app_footer', { version: APP_VERSION })}</p>
      <Licenses t={t} />
    </div>
  );
}
