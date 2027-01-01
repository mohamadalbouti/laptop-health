// @vitest-environment happy-dom
//
// The whole UI against every committed fixture, in both languages, on
// every tab (SPEC-WINDOWS-V1 §7): no missing translation key, no empty
// tab, the no-admin state explains what is missing, and system strings
// with HTML and U+202E are shown as text and never run (SPEC-SECURITY §5).

import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_NAMES, rawFixture } from '../../tests/helpers/fixtures.ts';
import { repeatedSentences } from '../../tests/helpers/repeated-text.ts';
import { App } from './App.tsx';
import { Sys } from './components.tsx';
import { DEFAULT_PREFS, type AppInfo, type Bridge, type Prefs, type UnlockOutcome } from './bridge.ts';
import type { HistoryRecord } from '../engine/history.ts';
import { keysOf, missingKeys, PLAIN_NUMBERS, translator, type Lang } from './i18n.ts';
import type { ProgressEvent } from './progress.ts';
import { TAB_KEYS } from './tabs/shared.ts';

interface Fake extends Bridge {
  written: Prefs[];
  history: HistoryRecord[];
  deleted: number;
  standardRuns: number;
  unlockRuns: number;
}

function fakeBridge(opts: {
  fixture: string;
  prefs?: Prefs | null;
  info?: Partial<AppInfo>;
  unlock?: UnlockOutcome;
  failCollect?: unknown;
  raw?: unknown;
}): Fake {
  let listener: ((e: ProgressEvent) => void) | null = null;
  const b: Fake = {
    written: [],
    history: [],
    deleted: 0,
    standardRuns: 0,
    unlockRuns: 0,
    appInfo: async () => ({ elevated: false, packaged: false, unlockAvailable: true, devUnlock: false, startedMs: 1000, ...opts.info }),
    collectStandard: async () => {
      b.standardRuns++;
      listener?.({ stage: 'wmi.os', state: 'started' });
      listener?.({ stage: 'wmi.os', state: 'ok' });
      if (opts.failCollect !== undefined) throw opts.failCollect;
      return opts.raw ?? rawFixture(opts.fixture);
    },
    unlock: async () => {
      b.unlockRuns++;
      return { snapshot: rawFixture('synth-unlocked'), unlock: opts.unlock ?? 'dev_fixture' };
    },
    readPrefs: async () => opts.prefs ?? null,
    writePrefs: async (p) => {
      b.written.push(p);
    },
    appendHistory: async (r) => {
      b.history.push(r);
      return true;
    },
    deleteAllData: async () => {
      b.deleted++;
    },
    onProgress: async (cb) => {
      listener = cb;
      return () => {
        listener = null;
      };
    },
  };
  return b;
}

// Built from code points: the source itself must hold no bidi controls.
const BIDI_CONTROL = new RegExp(`[${String.fromCodePoint(0x202a)}-${String.fromCodePoint(0x202e)}${String.fromCodePoint(0x2066)}-${String.fromCodePoint(0x2069)}]`);

const ready = () => screen.findByRole('tablist', undefined, { timeout: 5000 });
/** Text that Arabic pages split into isolated runs (src/ui/bidi.ts): the
 *  innermost element whose whole text is `s`. */
const wholeText = (s: string) => (_: string, el: Element | null) =>
  el?.textContent === s && ![...el.children].some((c) => c.textContent === s);

beforeEach(() => missingKeys.clear());
afterEach(() => cleanup());

describe('every fixture, both languages, every tab', () => {
  for (const name of FIXTURE_NAMES) {
    for (const lang of ['en', 'ar'] as Lang[]) {
      it(`${name} (${lang})`, async () => {
        const bridge = fakeBridge({ fixture: name, prefs: { ...DEFAULT_PREFS, lang } });
        render(<App bridge={bridge} now={() => 4000} />);
        await ready();
        expect(document.documentElement.dir).toBe(lang === 'ar' ? 'rtl' : 'ltr');
        const t = translator(lang);
        for (const tab of TAB_KEYS) {
          fireEvent.click(screen.getByRole('tab', { name: t(`ui.tab.${tab}`) }));
          const pane = screen.getByRole('tabpanel');
          // No empty tab, and no tab that fell into its error boundary.
          expect((pane.textContent ?? '').trim().length, `${tab} is empty`).toBeGreaterThan(20);
          expect(within(pane).queryByText(t('ui.tab.failed_title')), `${tab} failed`).toBeNull();
        }
        expect([...missingKeys]).toEqual([]);
        // HTML in system strings never becomes elements.
        expect(document.querySelectorAll('script, img, iframe, object')).toHaveLength(0);
        expect(document.body.textContent ?? '').not.toMatch(BIDI_CONTROL);
        expect(bridge.history).toHaveLength(1);
      });
    }
  }
});

describe('hostile system strings (SPEC-SECURITY §5)', () => {
  it('shows <script>, tags and U+202E as inert text', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-injection' })} />);
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Program usage' }));
    const pane = screen.getByRole('tabpanel');
    expect(pane.textContent).toContain('<script>alert(1)</script>');
    expect(pane.querySelector('script')).toBeNull();
    expect(pane.textContent).not.toContain(String.fromCodePoint(0x202e));
    // Each system string sits in its own isolated <bdi>.
    const bdi = [...pane.querySelectorAll('bdi')].find((b) => b.textContent?.includes('invoice'));
    expect(bdi?.getAttribute('dir')).toBe('auto');
  });
});

describe('app footer line (ADR 0017)', () => {
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  const expected: Record<Lang, string> = {
    en: `SpecFit v${version} · © 2026 Mohamad Samer Albouti · zinadsec.com · All rights reserved`,
    ar: `SpecFit الإصدار ${version} · © 2026 Mohamad Samer Albouti · zinadsec.com · جميع الحقوق محفوظة`,
  };

  for (const lang of ['en', 'ar'] as Lang[]) {
    it(`shows the version from package.json in one line, on every tab (${lang})`, async () => {
      render(<App bridge={fakeBridge({ fixture: FIXTURE_NAMES[0]!, prefs: { ...DEFAULT_PREFS, lang } })} />);
      await ready();
      const t = translator(lang);
      for (const tab of TAB_KEYS) {
        fireEvent.click(screen.getByRole('tab', { name: t(`ui.tab.${tab}`) }));
        const line = document.querySelector('.app-footer');
        expect(line?.textContent).toBe(expected[lang]);
        if (lang === 'en') {
          expect(line?.childNodes).toHaveLength(1);
          expect(line?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
        } else {
          // Arabic: the version and the Latin names keep their own order.
          const runs = [...(line?.querySelectorAll('bdi') ?? [])];
          expect(runs.every((b) => b.getAttribute('dir') === 'ltr')).toBe(true);
          expect(runs.map((b) => b.textContent)).toEqual(expect.arrayContaining([version, 'zinadsec.com']));
        }
      }
    });
  }

  // jsdom has no layout, so this checks the rule that keeps the fixed bar off
  // the content: the bar is one line of a fixed height, and the page always
  // ends with more room than that height. The real window was checked by eye.
  it('never covers the last content: fixed one-line bar, page ends with room for it', () => {
    const css = readFileSync('src/ui/styles/app.css', 'utf8');
    const rule = (sel: string) => {
      const m = new RegExp(`(?:^|\\n)${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
      expect(m, sel).not.toBeNull();
      return m![1]!.replace(/\s+/g, ' ');
    };
    const bar = rule('.app-footer');
    expect(bar).toContain('position: fixed');
    expect(bar).toContain('block-size: var(--app-footer-h)');
    expect(bar).toContain('box-sizing: border-box');
    expect(bar).toContain('white-space: nowrap');
    // Solid, so text scrolling under it never shows through.
    expect(bar).toContain('background: var(--bg)');
    expect(bar).not.toMatch(/opacity|transparent|rgba|hsla|color-mix/);
    expect(rule('.wrap')).toMatch(/padding-block: \S+ calc\(var\(--app-footer-h\) \+ \d+px\)/);
    expect(css).toMatch(/--app-footer-h: \d+px/);
    // The bar sits outside the tab panel, so every tab ends the same way.
    expect(rule(':root')).toContain('--app-footer-h');
  });

  it('Tauri takes its version from package.json, the same single source', () => {
    const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')) as Record<string, unknown>;
    expect(conf.version).toBe('../package.json');
    expect(conf.productName).toBe('SpecFit');
    expect(conf.mainBinaryName).toBe('laptop-health');
    // Fixed from the first public release on: it names the user-data folder.
    expect(conf.identifier).toBe('com.zinadsec.specfit');
  });
});

describe('no administrator rights (SPEC-WINDOWS-V1 §7)', () => {
  it('says what is missing and offers Unlock; Unlock is a new round', async () => {
    const bridge = fakeBridge({ fixture: 'synth-no-admin', info: { devUnlock: true } });
    render(<App bridge={bridge} />);
    await ready();
    expect(screen.getAllByText(/need administrator rights/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Storage' }));
    expect(screen.getAllByText('Needs administrator rights').length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'Unlock' })[0]!);
    await screen.findByText('Development only: synthetic data');
    expect(bridge.unlockRuns).toBe(1);
    // The fixture is not this laptop: never recorded in the history.
    expect(bridge.history).toHaveLength(1);
    // After Unlock, no Unlock button until a standard round again.
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
  });

  it('hides Unlock when the helper is not installed, and says so', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-no-admin', info: { unlockAvailable: false } })} />);
    await ready();
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
    expect(screen.getAllByText(/the part that reads them is not installed/).length).toBeGreaterThan(0);
  });

  it('the Store edition says what it does not read, never Unlock nor "not installed" (ADR 0019 §2)', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-no-admin', info: { packaged: true, unlockAvailable: false } })} />);
    await ready();
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
    expect(screen.queryByText(/not installed/)?.textContent ?? null).toBeNull();
    expect(screen.queryByText(/Press Unlock/)).toBeNull();
    expect(screen.getAllByText(/This edition from the Microsoft Store runs without administrator rights/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Mining & stealth check' }));
    expect(screen.getByText(/checks many Windows services/)).toBeTruthy();
    expect(screen.queryByText(/Unlock adds them/)).toBeNull();
    // No tab names Unlock or "not installed" in this edition.
    for (const tab of screen.getAllByRole('tab')) {
      fireEvent.click(tab);
      const text = document.querySelector('main')?.textContent ?? document.body.textContent ?? '';
      expect(text, tab.textContent ?? '').not.toMatch(/Unlock|not installed/);
    }
  });

  it('shows the unelevated readings, and where a service path comes from (ADR 0030)', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-native', info: { packaged: true, unlockAvailable: false } })} />);
    await ready();
    const open = (tab: string) => {
      fireEvent.click(screen.getByRole('tab', { name: translator('en')(`ui.tab.${tab}`) }));
      return screen.getByRole('tabpanel').textContent ?? '';
    };
    const t = translator('en');
    expect(open('sec')).toContain(t('ui.sec.path_from_service'));
    const storage = open('storage');
    expect(storage).toContain(t('ui.storage.media_errors'));
    expect(storage).not.toContain(t('ui.storage.needs_admin'));
    expect(open('hw')).toContain(t('ui.hw.tpm_needs_admin'));
  });

  // ADR 0024 §2: "press Unlock" only with a button to press, and one box per
  // tab about administrator rights, with no sentence said twice.
  for (const lang of ['en', 'ar'] as Lang[]) {
    for (const [what, info] of [
      ['no helper beside the app', { packaged: false, unlockAvailable: false }],
      ['Store edition', { packaged: true, unlockAvailable: false }],
      ['Unlock available', { packaged: false, unlockAvailable: true }],
    ] as const) {
      it(`one administrator-rights box per tab, Unlock named only with its button: ${what} (${lang})`, async () => {
        render(<App bridge={fakeBridge({ fixture: 'synth-no-admin', info, prefs: { ...DEFAULT_PREFS, lang } })} />);
        await ready();
        const t = translator(lang);
        const titles = [t('ui.unlock.needs_title'), t('ui.no_unlock.title')];
        let boxes = 0;
        for (const tab of TAB_KEYS) {
          fireEvent.click(screen.getByRole('tab', { name: t(`ui.tab.${tab}`) }));
          const pane = screen.getByRole('tabpanel');
          const text = pane.textContent ?? '';
          const found = [...pane.querySelectorAll('.alert > b')].filter((b) => titles.includes(b.textContent ?? ''));
          expect(found.length, tab).toBeLessThanOrEqual(1);
          boxes += found.length;
          if (!info.unlockAvailable) expect(text, tab).not.toContain('Unlock');
          for (const p of [t('risk.note.unlock_adds_paths'), t('ui.no_unlock.sec_paths'), t('ui.store.not_available'), t('ui.store.sec_services'), t('ui.unlock.not_available')]) {
            expect(text.split(p).length - 1, `${tab}: ${p}`).toBeLessThanOrEqual(1);
          }
          // The Store reason opens two sentences; only one may be on a tab.
          const opening = lang === 'en' ? 'This edition from the Microsoft Store' : 'تعمل هذه النسخة من متجر مايكروسوفت';
          expect(text.split(opening).length - 1, tab).toBeLessThanOrEqual(1);
        }
        expect(boxes).toBeGreaterThanOrEqual(4);
      });
    }
  }

  it('a packaged copy WITH the helper keeps Unlock (the update after approval)', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-no-admin', info: { packaged: true, unlockAvailable: true } })} />);
    await ready();
    expect(screen.getAllByRole('button', { name: 'Unlock' }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/checks many Windows services/)).toBeNull();
  });

  it('shows why a real Unlock did not add the fields', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-no-admin', unlock: 'declined' })} />);
    await ready();
    fireEvent.click(screen.getAllByRole('button', { name: 'Unlock' })[0]!);
    await screen.findByText('Unlock could not add the extra readings');
    expect(screen.getByText(/declined the Windows permission prompt/)).toBeTruthy();
  });

  it('from a changeable folder, says in plain words why and what to do', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-no-admin', unlock: 'location' })} />);
    await ready();
    fireEvent.click(screen.getAllByRole('button', { name: 'Unlock' })[0]!);
    const why = await screen.findByText(/To protect you, Unlock only works when the app is installed in a protected place/);
    expect(why.textContent).toMatch(/Install the app .* open it from there, and press Unlock again/);
  });

  it('the Unlock wording has no technical terms, in either language', () => {
    for (const lang of ['en', 'ar'] as Lang[]) {
      const t = translator(lang);
      const keys = ['needs_title', 'not_available', 'failed_title', 'outcome.location', 'outcome.rejected', 'outcome.helper_failed', 'outcome.timeout', 'outcome.unavailable'];
      for (const k of keys) expect(t(`ui.unlock.${k}`)).not.toMatch(/writable|helper|elevat|قابل للكتابة|المساعد|المرتفع/i);
    }
  });
});

// ADR 0025 §1: no sentence twice on the screen, in or out of a box, whatever
// the tab. The whole page is read, not only the tab panel: the verdict above
// and the footer below are on the same screen.
describe('no sentence is said twice', () => {
  it('the check itself sees a repeat in a box, a note and a table', () => {
    const div = document.createElement('div');
    div.append(...['p', 'td', 'p', 'td'].map((tag) => Object.assign(document.createElement(tag), { textContent: 'Some paths need administrator rights. Other text here is fine, 3 of 4' })));
    expect(repeatedSentences(div)).toEqual(['Some paths need administrator rights', 'Other text here is fine, 3 of 4']);
  });

  const STORE = { packaged: true, unlockAvailable: false };
  const EDITIONS = [
    ['Store edition', STORE, FIXTURE_NAMES],
    ['no helper beside the app', { packaged: false, unlockAvailable: false }, ['synth-no-admin', 'synth-miner']],
    ['Unlock available', { packaged: false, unlockAvailable: true }, ['synth-no-admin', 'synth-miner']],
    ['after a declined Unlock', { packaged: false, unlockAvailable: true }, ['synth-no-admin']],
  ] as const;
  for (const lang of ['en', 'ar'] as Lang[]) {
    for (const [what, info, fixtures] of EDITIONS) {
      it(`on every tab: ${what} (${lang})`, async () => {
        const t = translator(lang);
        const found: string[] = [];
        for (const fixture of fixtures) {
          render(<App bridge={fakeBridge({ fixture, info, unlock: 'declined', prefs: { ...DEFAULT_PREFS, lang } })} now={() => 4000} />);
          await ready();
          if (what === 'after a declined Unlock') {
            fireEvent.click(screen.getAllByRole('button', { name: t('ui.unlock.button') })[0]!);
            await screen.findByText(wholeText(t('ui.unlock.failed_title')));
          }
          for (const tab of TAB_KEYS) {
            fireEvent.click(screen.getByRole('tab', { name: t(`ui.tab.${tab}`) }));
            found.push(...repeatedSentences(document.body).map((s) => `${fixture}, ${tab}: ${s}`));
          }
          cleanup();
        }
        expect(found).toEqual([]);
      });
    }
  }
});

describe('drives and paths keep their own direction in Arabic (ADR 0025 §2)', () => {
  it('a drive is isolated and has no colon to land on the wrong side', async () => {
    const raw = structuredClone(rawFixture('synth-i7-1360p')) as Record<string, unknown>;
    const GB = 1024 ** 3;
    const vol = (id: string) => ({ deviceId: id, label: 'بيانات', fileSystem: 'NTFS', sizeBytes: 100 * GB, freeBytes: 8 * GB });
    raw.volumes = { status: 'ok', source: 'synthetic', value: [vol('C:'), vol('D:')] };
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', raw, prefs: { ...DEFAULT_PREFS, lang: 'ar' } })} />);
    await ready();
    const t = translator('ar');
    for (const [tab, drive, sentence] of [
      ['overview', 'C', 'القسم C ممتلئ بنسبة 92%.'],
      ['upgrade', 'C, D', 'القسم C, D ممتلئ'],
      ['storage', 'C', 'القسم C بيانات'],
    ] as const) {
      fireEvent.click(screen.getByRole('tab', { name: t(`ui.tab.${tab}`) }));
      const pane = screen.getByRole('tabpanel');
      expect(pane.textContent, tab).toContain(sentence);
      expect(pane.textContent, tab).not.toMatch(/\b[CD]:/);
      expect([...pane.querySelectorAll('bdi')].find((b) => b.textContent === drive)?.getAttribute('dir'), tab).toBe('ltr');
    }
  });

  it('every path shown is isolated as LTR, an Arabic folder first too', async () => {
    const t = translator('ar');
    let paths = 0;
    for (const fixture of FIXTURE_NAMES) {
      render(<App bridge={fakeBridge({ fixture, prefs: { ...DEFAULT_PREFS, lang: 'ar' } })} />);
      await ready();
      for (const tab of TAB_KEYS) {
        fireEvent.click(screen.getByRole('tab', { name: t(`ui.tab.${tab}`) }));
        for (const b of screen.getByRole('tabpanel').querySelectorAll('bdi')) {
          if (!/\\/.test(b.textContent ?? '')) continue;
          paths++;
          expect(b.getAttribute('dir'), b.textContent ?? '').toBe('ltr');
        }
      }
      cleanup();
    }
    expect(paths).toBeGreaterThan(20);
    render(<Sys text={'\\مجلد\\a.exe'} />);
    expect(document.querySelector('bdi')?.getAttribute('dir')).toBe('ltr');
  });
});

describe('Latin and digit runs keep their order in Arabic (1.0.1)', () => {
  const ARABIC = /[؀-ۿ]/;
  const RUN = /[A-Za-z0-9]/;
  /** Text nodes not inside a <bdi>, <pre> or <code>. */
  const loose = (root: Element) => {
    const out: string[] = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.parentElement?.closest('bdi, pre, code, option, textarea')) continue;
      out.push(n.textContent ?? '');
    }
    return out;
  };

  it('no Arabic sentence holds a bare Latin or digit run, on every fixture and tab', async () => {
    const t = translator('ar');
    for (const fixture of FIXTURE_NAMES) {
      render(<App bridge={fakeBridge({ fixture, prefs: { ...DEFAULT_PREFS, lang: 'ar' } })} />);
      await ready();
      for (const tab of TAB_KEYS) {
        fireEvent.click(screen.getByRole('tab', { name: t(`ui.tab.${tab}`) }));
        const bad = loose(document.body).filter((s) => (ARABIC.test(s) && RUN.test(s)) || (/[0-9]/.test(s) && /[A-Za-z]/.test(s)));
        expect(bad, `${fixture} ${tab}`).toEqual([]);
      }
      cleanup();
    }
  });

  it('English pages are not split', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', prefs: { ...DEFAULT_PREFS, lang: 'en' } })} />);
    await ready();
    expect(document.querySelector('.app-footer bdi')).toBeNull();
  });
});

describe('1.0.1 wording', () => {
  it('virtualization not needed for the work reads "Not required", not "No"', async () => {
    for (const lang of ['en', 'ar'] as Lang[]) {
      const t = translator(lang);
      render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', prefs: { ...DEFAULT_PREFS, lang, profile: 'dev' } })} />);
      await ready();
      fireEvent.click(screen.getByRole('tab', { name: t('ui.tab.upgrade') }));
      const row = [...screen.getByRole('tabpanel').querySelectorAll('dl div')].find((r) => r.querySelector('dt')?.textContent === t('ui.upgrade.virt'));
      expect(row?.textContent, lang).toBe(t('ui.upgrade.virt') + t('ui.upgrade.virt_no'));
      cleanup();
    }
  });

  it('a scan that read no program never says "None of the 0"', async () => {
    const raw = structuredClone(rawFixture('synth-i7-1360p')) as { sample: { processes: { value: unknown[] } } };
    raw.sample.processes.value = [];
    const t = translator('en');
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', raw })} />);
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: t('ui.tab.sec') }));
    const pane = screen.getByRole('tabpanel');
    expect(pane.textContent).toContain(t('ui.sec.flagged_unread'));
    expect(pane.textContent).not.toContain('None of the 0');
  });
});

describe('numbers that name a thing have no thousands separator', () => {
  for (const lang of ['en', 'ar'] as Lang[]) {
    it(`years and resolutions plain, counts grouped (${lang})`, () => {
      const t = translator(lang);
      for (const key of ['ui.upgrade.cpu_value', 'reco.ceiling.limited', 'reco.ceiling.worth']) {
        expect(t(key, { year: 2020 })).toContain('2020');
      }
      expect(t('ui.hw.resolution', { w: 1920, h: 1080, hz: 60 })).toMatch(/1920.*1080/);
      expect(t('diag.value.items', { count: 2020 })).toContain('2,020');
      // Every placeholder that looks like a year, an id or a port is covered.
      const names = new Set(keysOf(lang).flatMap((k) => [...t(k).matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]!)));
      for (const n of names) if (/^(year|.*Year|pid|.*Pid|port|.*Port|build)$/.test(n)) expect(PLAIN_NUMBERS.has(n), n).toBe(true);
    });

    it(`no tab shows a year with a separator, on every fixture (${lang})`, async () => {
      for (const name of FIXTURE_NAMES) {
        render(<App bridge={fakeBridge({ fixture: name, prefs: { ...DEFAULT_PREFS, lang } })} />);
        await ready();
        fireEvent.click(screen.getByRole('tab', { name: translator(lang)('ui.tab.upgrade') }));
        // Money and sizes may be grouped; 1990-2039 with a comma is a year only
        // when no unit follows it.
        const text = screen.getByRole('tabpanel').textContent ?? '';
        expect([...text.matchAll(/.{0,12}\b(?:1,99\d|2,0[0-3]\d)\b.{0,8}/g)].map((m) => m[0]).filter((x) => !/(?:GB|NOK|غ)/.test(x)), name).toEqual([]);
        cleanup();
      }
    });
  }
});

describe('search in Running in background', () => {
  it('filters all four lists, and says when nothing matches', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-miner' })} />);
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Running in background' }));
    const pane = screen.getByRole('tabpanel');
    const items = () => pane.querySelectorAll('tbody tr, .plist > li').length;
    const before = items();
    expect(before).toBeGreaterThan(0);
    const first = pane.querySelector('tbody tr b, .plist > li b')!.textContent!;
    const box = within(pane).getByRole('searchbox');
    fireEvent.input(box, { target: { value: first.toUpperCase() } });
    await waitFor(() => expect(items()).toBeGreaterThan(0));
    expect(pane.textContent).toContain(first);
    fireEvent.input(box, { target: { value: 'no-such-program-anywhere' } });
    await waitFor(() => expect(items()).toBe(0));
    expect(within(pane).getAllByText('Nothing here matches the search.').length).toBeGreaterThan(0);
    fireEvent.input(box, { target: { value: '' } });
    await waitFor(() => expect(items()).toBe(before));
  });
});

describe('choices, language, theme, scan again, delete', () => {
  it('English by default; Arabic mirrors at once and is saved', async () => {
    // First run: no saved choice (readPrefs gives null). SPEC-WINDOWS-V1 §2:
    // English, whatever the system language, so LTR even from an RTL start.
    document.documentElement.dir = 'rtl';
    const bridge = fakeBridge({ fixture: 'synth-2018-i7-8550u' });
    render(<App bridge={bridge} />);
    await ready();
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.dataset.theme).toMatch(/light|dark/);
    fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    expect(screen.getByRole('heading', { name: 'هل عتادك مناسب لشغلك؟' })).toBeTruthy();
    expect(bridge.written.at(-1)).toEqual({ ...DEFAULT_PREFS, lang: 'ar' });
    expect(bridge.standardRuns).toBe(1);
  });

  it('<html dir> follows the language: on start from a saved choice, and after each switch', async () => {
    for (const saved of ['en', 'ar'] as Lang[]) {
      // Start from the opposite direction, as a previous session would leave it.
      document.documentElement.dir = saved === 'en' ? 'rtl' : 'ltr';
      render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', prefs: { ...DEFAULT_PREFS, lang: saved } })} />);
      await ready();
      expect(document.documentElement.dir).toBe(saved === 'en' ? 'ltr' : 'rtl');
      expect(document.documentElement.lang).toBe(saved);
      for (const [button, dir, lang] of [['English', 'ltr', 'en'], ['العربية', 'rtl', 'ar'], ['English', 'ltr', 'en']] as const) {
        fireEvent.click(screen.getByRole('button', { name: button }));
        await waitFor(() => expect(document.documentElement.dir).toBe(dir));
        expect(document.documentElement.lang).toBe(lang);
      }
      cleanup();
    }
  });

  it('<html dir> follows the language on the failed-scan screen too', async () => {
    document.documentElement.dir = 'rtl';
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', prefs: { ...DEFAULT_PREFS, lang: 'en' }, failCollect: 'failed' })} />);
    await screen.findByRole('alert');
    expect(document.documentElement.dir).toBe('ltr');
    fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('ltr'));
  });

  it('a work type recomputes the verdict at once, without a new scan', async () => {
    const bridge = fakeBridge({ fixture: 'synth-2012-i7-3630qm' });
    render(<App bridge={bridge} />);
    await ready();
    const before = document.querySelector('.ring')?.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Gaming' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gaming' }).getAttribute('aria-pressed')).toBe('true'));
    expect(document.querySelector('.ring')?.textContent).not.toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'Local models' }));
    expect(bridge.written.at(-1)).toMatchObject({ profile: 'gaming', aiUsage: 'local' });
    expect(bridge.standardRuns).toBe(1);
  });

  it('all eight work types and four AI uses are offered', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p' })} />);
    await ready();
    expect(within(screen.getByRole('group', { name: 'Main kind of work' })).getAllByRole('button')).toHaveLength(8);
    expect(within(screen.getByRole('group', { name: 'How you use AI' })).getAllByRole('button')).toHaveLength(4);
  });

  it('scan again runs a new standard round', async () => {
    const bridge = fakeBridge({ fixture: 'synth-i7-1360p' });
    render(<App bridge={bridge} />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Scan again' }));
    await waitFor(() => expect(bridge.standardRuns).toBe(2));
    await ready();
    expect(bridge.history).toHaveLength(2);
  });

  it('theme and language are toolbar buttons; no Settings menu', async () => {
    const bridge = fakeBridge({ fixture: 'synth-i7-1360p' });
    render(<App bridge={bridge} />);
    await ready();
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
    const header = document.querySelector('header.top') as HTMLElement;
    const theme = within(header).getByRole('group', { name: 'Theme' });
    expect(within(theme).getAllByRole('button')).toHaveLength(3);
    // The group says what it is on screen; Auto is one short word, its meaning in a tooltip.
    expect(within(header).getByText('Theme')).toBeTruthy();
    expect(within(theme).getByRole('button', { name: 'Auto' }).getAttribute('title')).toMatch(/Windows/);
    fireEvent.click(within(theme).getByRole('button', { name: 'Dark' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    expect(bridge.written.at(-1)).toMatchObject({ theme: 'dark' });
    // Delete all data is not in the toolbar: its own box, in the danger colour.
    expect(within(header).queryByRole('button', { name: 'Delete all data' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete all data' }).closest('.danger-zone')).not.toBeNull();
  });

  it('delete all data asks first, then returns to first-run settings', async () => {
    const bridge = fakeBridge({ fixture: 'synth-i7-1360p', prefs: { lang: 'en', theme: 'dark', profile: 'gaming', aiUsage: 'local' } });
    render(<App bridge={bridge} />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Delete all data' }));
    expect(bridge.deleted).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }));
    await screen.findByText(/All data was deleted/);
    expect(bridge.deleted).toBe(1);
    expect(screen.getByRole('button', { name: 'Office & Web' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Cloud AI apps' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('open-source licenses: listed on request, in both languages, texts opened one by one (ADR 0027)', async () => {
    for (const lang of ['en', 'ar'] as Lang[]) {
      const t = translator(lang);
      render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', prefs: { ...DEFAULT_PREFS, lang } })} />);
      await ready();
      const box = screen.getByRole('region', { name: t('ui.settings.licenses_title') });
      expect(box.querySelector('details')).toBeNull();
      // One small button, after Delete all data, not a box of its own.
      expect(box.textContent).toBe(t('ui.settings.licenses_title'));
      expect(document.querySelector('.danger-zone')!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(within(box).getByRole('button', { name: t('ui.settings.licenses_title') }));
      await waitFor(() => expect(box.querySelectorAll('details').length).toBeGreaterThan(100));
      expect(repeatedSentences(document.body)).toEqual([]);
      const item = [...box.querySelectorAll('details')].find((d) => d.textContent?.startsWith('option-ext'))!;
      expect(item.textContent).toContain('MPL-2.0');
      expect(item.querySelector('pre')).toBeNull();
      item.open = true;
      fireEvent(item, new Event('toggle'));
      await waitFor(() => expect(item.querySelector('pre')?.textContent).toContain('Mozilla Public License'));
      fireEvent.click(within(box).getByRole('button', { name: t('ui.settings.licenses_title') }));
      expect(box.querySelector('details')).toBeNull();
      cleanup();
    }
  });

  it('a failed scan says so and offers to try again', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', failCollect: 'busy' })} />);
    expect(await screen.findByText('A scan is already running.')).toBeTruthy();
  });

  it('new-laptop tiers: each value under its label, and the basis is stated', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p' })} />);
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Upgrade & buying' }));
    expect(screen.getByText(/The suggested tier is based on your selections/)).toBeTruthy();
    const tiers = document.querySelector('.grid.tiers');
    expect(tiers?.querySelectorAll('.card').length).toBeGreaterThan(0);
    for (const dl of tiers!.querySelectorAll('dl')) expect(dl.classList.contains('stack')).toBe(true);
    expect(screen.getByText(/No stores, purchase links, or commissions/)).toBeTruthy();
  });

  it('low free space: each volume shows its engine level, the alert takes the most urgent', async () => {
    const raw = structuredClone(rawFixture('synth-i7-1360p')) as Record<string, unknown>;
    const GB = 1024 ** 3;
    const vol = (id: string, usedPct: number) => ({ deviceId: id, label: null, fileSystem: 'NTFS', sizeBytes: 100 * GB, freeBytes: (100 - usedPct) * GB });
    raw.volumes = { status: 'ok', source: 'synthetic', value: [vol('C:', 86), vol('D:', 92)] };
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p', raw })} />);
    await ready();
    const alert = screen.getByText('Low free space').closest('.alert');
    expect(alert?.classList.contains('a-high')).toBe(true);
    expect(within(alert as HTMLElement).getByText('Attention').classList.contains('t-warn')).toBe(true);
    expect(within(alert as HTMLElement).getByText('High').classList.contains('t-high')).toBe(true);
  });

  it('shows the time from opening to the first result in Diagnostics', async () => {
    render(<App bridge={fakeBridge({ fixture: 'synth-i7-1360p' })} now={() => 13_500} />);
    await ready();
    fireEvent.click(screen.getByRole('tab', { name: 'Diagnostics' }));
    expect(screen.getByText('12.5 s')).toBeTruthy();
  });
});

describe('reported elevated (unreachable since ADR 0018; defence in depth)', () => {
  it('never writes prefs, history or deletes', async () => {
    const bridge = fakeBridge({ fixture: 'synth-i7-1360p', info: { elevated: true } });
    render(<App bridge={bridge} />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Gaming' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete all data' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }));
    await screen.findByText(/The data could not be deleted/);
    expect(bridge.written).toEqual([]);
    expect(bridge.history).toEqual([]);
    expect(bridge.deleted).toBe(0);
  });
});
