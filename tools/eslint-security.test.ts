// Proves the SPEC-SECURITY §5 lint rules fire. If someone weakens
// eslint.config.js, this test fails before the weakened config can merge.

import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: process.cwd() });

// The first lintText call builds the type-aware TypeScript program, which
// takes several seconds on a cold, loaded machine and used to time out the
// first case. Warm it once here, with a generous limit, so every case below
// measures only the rule check.
beforeAll(async () => {
  await eslint.lintText('export {};\n', { filePath: 'src/ui/probe.tsx' });
}, 60_000);

async function ruleIdsFor(code: string, filePath = 'src/ui/probe.tsx'): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? 'fatal');
}

const forbidden: Array<[string, string]> = [
  ['innerHTML assignment', 'const el = document.body; el.innerHTML = name;'],
  ['innerHTML read', 'const x = document.body.innerHTML;'],
  ['outerHTML', 'document.body.outerHTML = name;'],
  ['insertAdjacentHTML', "document.body.insertAdjacentHTML('beforeend', name);"],
  ['document.write', 'document.write(name);'],
  ['document.writeln', 'document.writeln(name);'],
  ['dangerouslySetInnerHTML (JSX)', 'const v = <div dangerouslySetInnerHTML={{ __html: name }} />;'],
  ['dangerouslySetInnerHTML (props object)', 'const p = { dangerouslySetInnerHTML: { __html: name } };'],
  ['eval', 'eval(name);'],
  ['new Function', "const f = new Function('return 1');"],
  ['setTimeout with string', "setTimeout('alert(1)', 10);"],
  ['window.setInterval with template', 'window.setInterval(`run()`, 10);'],
  ['createContextualFragment', 'document.createRange().createContextualFragment(name);'],
];

describe('ESLint security rules (SPEC-SECURITY §5)', () => {
  it.each(forbidden)('rejects %s', async (_label, snippet) => {
    const ids = await ruleIdsFor(`declare const name: string;\n${snippet}\n`);
    const security = ids.filter((id) =>
      ['no-restricted-properties', 'no-restricted-syntax', 'no-eval', 'no-implied-eval', 'no-new-func'].includes(id),
    );
    expect(security.length, `expected a security error, got: ${ids.join(', ') || 'none'}`).toBeGreaterThan(0);
  });

  it('allows safe text rendering', async () => {
    const ids = await ruleIdsFor(
      'declare const name: string;\nconst el = document.createElement("span");\nel.textContent = name;\nsetTimeout(() => el.remove(), 10);\nexport const v = <span>{name}</span>;\n',
    );
    expect(ids).toEqual([]);
  });
});
