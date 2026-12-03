// Small shared components. System strings (process names, paths, model
// names) are attacker-controlled: they are only ever rendered as text
// nodes, made display-safe by safeText and isolated in <bdi> so a
// right-to-left override cannot reorder the text around them.

import { Component, type ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { safeText } from '../engine/safe-text.ts';
import type { Msg } from '../engine/fields.ts';
import type { FieldStatus } from '../../schema/src/field.ts';
import type { T } from './i18n.ts';
import { pct } from './view.ts';

/** A drive, a path or a command line reads left to right whatever letters it
 *  holds: "auto" would turn one that starts with an Arabic folder around
 *  (ADR 0025). */
const PATH = /^[A-Za-z]:|\\|^%[^%]+%/;

export function Sys({ text, mono, max }: { text: unknown; mono?: boolean; max?: number }) {
  const s = safeText(text, max);
  return (
    <bdi dir={PATH.test(s) ? 'ltr' : 'auto'} class={mono ? 'mono' : undefined} title={mono ? s : undefined}>
      {s}
    </bdi>
  );
}

/** "C:" as "C": even isolated, the colon sits on the side where an Arabic
 *  reader meets it first, and "C:" is read ":C". */
const driveNames = (s: string): string => s.replace(/\b([A-Za-z]):(?=,|$)/g, '$1');

/** An engine message, each text parameter (a name, a drive) isolated. */
export function MsgText({ t, m }: { t: T; m: Msg }) {
  const params = m.params ?? {};
  // t() leaves a placeholder it has no value for, so numbers go in first.
  const text = t(m.key, Object.fromEntries(Object.entries(params).filter(([, v]) => typeof v === 'number')));
  return (
    <>
      {text.split(/(\{[A-Za-z0-9_]+\})/).map((part, i) => {
        const name = part.slice(1, -1);
        const v = i % 2 === 1 && Object.hasOwn(params, name) ? params[name] : undefined;
        if (typeof v !== 'string') return part;
        const drive = name === 'drive' || name === 'volumes';
        return drive ? <bdi dir="ltr" key={i}>{driveNames(safeText(v))}</bdi> : <Sys key={i} text={v} />;
      })}
    </>
  );
}

/** Why a value is missing, never an empty cell or a zero. */
export function Missing({ t, status }: { t: T; status: FieldStatus | 'missing' }) {
  const key = status === 'ok' || status === 'missing' ? 'unavailable' : status;
  return <span class={`tag t-mut st-${key}`}>{t(`ui.status.${key}`)}</span>;
}

export function Section({ title, hint, children }: { title: string; hint?: string | undefined; children?: ComponentChildren }) {
  return (
    <section class="sec">
      <h3>{title}</h3>
      {hint ? <p class="hint">{hint}</p> : null}
      {children}
    </section>
  );
}

export type Tone = 'ok' | 'warn' | 'high' | 'bad' | 'acc' | 'mut';

export function Alert({ tone, title, children }: { tone: Tone; title?: string; children?: ComponentChildren }) {
  return (
    <div class={`alert a-${tone}`} role={tone === 'bad' || tone === 'high' || tone === 'warn' ? 'status' : undefined}>
      {title ? <b>{title}</b> : null}
      {children}
    </div>
  );
}

export function Tag({ tone, children }: { tone: Tone; children?: ComponentChildren }) {
  return <span class={`tag t-${tone}`}>{children}</span>;
}

export function Bar({ value }: { value: number | null }) {
  return (
    <div class="bar" aria-hidden="true">
      <i style={{ inlineSize: `${pct(value)}%` }} />
    </div>
  );
}

/** label: value rows. */
/** Label/value rows. `stack` puts each value under its label, for narrow cards. */
export function KV({ rows, stack = false }: { rows: Array<[string, ComponentChildren]>; stack?: boolean }) {
  return (
    <dl class={stack ? 'kv stack' : 'kv'}>
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Copies text with navigator.clipboard (ADR 0014 §A.6). */
export function CopyButton({ t, label, text }: { t: T; label: string; text: () => string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      setState('done');
    } catch {
      setState('failed');
    }
  };
  return (
    <span class="copy">
      <button type="button" class="btn ghost" onClick={() => void copy()}>
        {label}
      </button>
      {state !== 'idle' ? <span class="hint" role="status">{t(state === 'done' ? 'ui.copy.done' : 'ui.copy.failed')}</span> : null}
    </span>
  );
}

/**
 * One tab's boundary: a tab that throws shows a message, never a blank
 * pane, and the other tabs keep working (SPEC-WINDOWS-V1 §5.3).
 */
export class Boundary extends Component<{ t: T; children?: ComponentChildren }, { failed: boolean }> {
  override state = { failed: false };
  static override getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.setState({ failed: true });
  }
  override render() {
    if (this.state.failed) return <Alert tone="warn" title={this.props.t('ui.tab.failed_title')}>{this.props.t('ui.tab.failed_body')}</Alert>;
    return this.props.children;
  }
}
