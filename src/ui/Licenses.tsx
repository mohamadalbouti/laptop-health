// "Open-source component licenses" (ADR 0027), in the settings area at the
// end of the page. The notices are generated at build time and are large, so
// they are a chunk of their own, loaded on the first click; a license text is
// rendered only when its component is opened, always as a text node.

import { useState } from 'preact/hooks';
import type { T } from './i18n.ts';

interface Notices {
  packages: Array<{ name: string; version: string; license: string; source: string; texts: number[] }>;
  texts: string[];
}

function Component({ p, texts }: { p: Notices['packages'][number]; texts: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><bdi dir="ltr"><b>{p.name}</b> {p.version} · {p.license}</bdi></summary>
      {open ? (
        <div dir="ltr" lang="en">
          <p class="mono">{p.source}</p>
          {p.texts.map((i) => <pre key={i}>{texts[i]}</pre>)}
        </div>
      ) : null}
    </details>
  );
}

export function Licenses({ t }: { t: T }) {
  const [open, setOpen] = useState(false);
  const [notices, setNotices] = useState<Notices | null>(null);
  const [failed, setFailed] = useState(false);
  const toggle = () => {
    setOpen(!open);
    if (open || notices) return;
    setFailed(false);
    void import('../data/third-party-notices.json').then((m) => setNotices(m.default), () => setFailed(true));
  };
  return (
    <section class="licenses" aria-label={t('ui.settings.licenses_title')}>
      <div class="licenses-head">
        <div>
          <b>{t('ui.settings.licenses_title')}</b>
          <p class="hint">{t('ui.settings.licenses_hint')}</p>
        </div>
        <button type="button" class="btn ghost" aria-expanded={open} onClick={toggle}>
          {t(open ? 'ui.settings.licenses_hide' : 'ui.settings.licenses_show')}
        </button>
      </div>
      {open && failed ? <p role="status">{t('ui.settings.licenses_failed')}</p> : null}
      {open && notices ? (
        <>
          <p class="hint">{t('ui.settings.licenses_count', { n: notices.packages.length })}</p>
          <div class="licenses-list">
            {notices.packages.map((p) => <Component key={`${p.name}@${p.version}`} p={p} texts={notices.texts} />)}
          </div>
        </>
      ) : null}
    </section>
  );
}
