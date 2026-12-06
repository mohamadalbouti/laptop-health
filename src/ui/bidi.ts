// Latin and digit runs inside Arabic text, isolated as LTR (1.0.1).
//
// In an Arabic paragraph the bidi algorithm turns "2020-01" after an
// Arabic word into "01-2020", and "16 GB" into "GB 16". Wrapping each
// such run in <bdi dir="ltr"> keeps it in reading order without bidi
// control characters in the text (those are forbidden on the page).
//
// Done once, for every element, by a Preact vnode hook, so no component
// can forget it. Only text children are split; nothing is parsed as HTML.

import { Fragment, h, options, type VNode } from 'preact';

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN = /[A-Za-z]/;
const DIGIT = /[0-9]/;
/** A run starts and ends on a letter, a digit, a percent sign or a bracket,
 *  and may hold the punctuation of dates, versions, sizes and names. */
const RUN = /[A-Za-z0-9(][A-Za-z0-9.,:/+\-%×()_ ]*[A-Za-z0-9%)]|[A-Za-z0-9]/g;

/** Elements whose text is already isolated, is not shown as prose, or
 *  cannot hold an element. */
const SKIP = new Set(['bdi', 'pre', 'code', 'kbd', 'samp', 'style', 'script', 'title', 'textarea', 'option', 'svg']);

let active = false;

/** On for Arabic only: in an English page these runs are already in order. */
export function setIsolation(on: boolean): void {
  active = on;
}

const ltr = (s: string): VNode => h('bdi', { dir: 'ltr' }, s);

/** The string split into text and isolated runs, or null to leave it as is. */
export function isolate(s: string): (string | VNode)[] | null {
  if (!ARABIC.test(s)) {
    // A whole value in an Arabic page, like "16 GB" or "Core i7-1360P":
    // its own direction, or the unit lands before the number.
    return DIGIT.test(s) && LATIN.test(s) ? [ltr(s)] : null;
  }
  const out: (string | VNode)[] = [];
  let last = 0;
  for (const m of s.matchAll(RUN)) {
    const at = m.index;
    if (at > last) out.push(s.slice(last, at));
    out.push(ltr(m[0]));
    last = at + m[0].length;
  }
  if (out.length === 0) return null;
  if (last < s.length) out.push(s.slice(last));
  return out;
}

function mapChildren(c: unknown): unknown {
  if (typeof c === 'string') {
    const parts = isolate(c);
    return parts ?? c;
  }
  if (Array.isArray(c)) {
    let changed = false;
    const out = c.map((x) => {
      const y = mapChildren(x);
      if (y !== x) changed = true;
      return y;
    });
    return changed ? out : c;
  }
  return c;
}

const previous = options.vnode;
options.vnode = (vnode) => {
  if (active && (vnode.type === Fragment || (typeof vnode.type === 'string' && !SKIP.has(vnode.type)))) {
    const props = vnode.props as { children?: unknown };
    if (props.children !== undefined) {
      const next = mapChildren(props.children);
      if (next !== props.children) props.children = next;
    }
  }
  previous?.(vnode);
};
