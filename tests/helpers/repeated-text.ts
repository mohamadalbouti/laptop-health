// Sentences the app says more than once on one screen (ADR 0025).
//
// Text is read in blocks: every element ends one, except <bdi>, which holds a
// system string inside a sentence. A block that is only system strings is
// data, not something the app says, and is skipped. In a table cell only
// whole sentences count: a reading ("3 of 4", a status) may be the same on
// two rows, an explanation may not.

const MIN_WORDS = 4;

function blocks(root: Element): Array<{ text: string; cell: boolean }> {
  const out: Array<{ text: string; cell: boolean }> = [];
  let text = '';
  let own = false;
  const flush = (el: Element) => {
    if (own) out.push({ text: text.replace(/\s+/g, ' ').trim(), cell: el.closest('td') !== null });
    text = '';
    own = false;
  };
  const walk = (el: Element) => {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        text += n.textContent ?? '';
        own ||= /\p{L}/u.test(n.textContent ?? '');
      } else if (n.nodeType === 1) {
        if ((n as Element).tagName === 'BDI') text += n.textContent ?? '';
        else {
          flush(el);
          walk(n as Element);
          flush(n as Element);
        }
      }
    }
  };
  walk(root);
  flush(root);
  return out;
}

/** Every sentence of four words or more that is on `root` twice or more. */
export function repeatedSentences(root: Element): string[] {
  const seen = new Map<string, number>();
  for (const b of blocks(root)) {
    for (const s of b.text.split(/(?<=[.!?؟])\s+/)) {
      if (b.cell && (/\d/.test(s) || !/[.!?؟]$/.test(s))) continue;
      const key = s.replace(/[.!?؟]+$/, '');
      if (key.split(' ').length >= MIN_WORDS) seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  return [...seen].filter(([, n]) => n > 1).map(([s]) => s);
}
