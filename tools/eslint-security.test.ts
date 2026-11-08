// Proves the SPEC-SECURITY §5 lint rules fire, in both configs:
//   - eslint.config.js           the full lint, CI
//   - eslint.security.config.js  the light lint of staged files, pre-commit
// If someone weakens either config, this test fails in CI before the
// weakened config can merge.

import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';
import { securityRules } from '../eslint.security-rules.js';
import fullConfig from '../eslint.config.js';
import lightConfig from '../eslint.security.config.js';

const CONFIGS = {
  full: new ESLint({ cwd: process.cwd() }),
  light: new ESLint({ cwd: process.cwd(), overrideConfigFile: 'eslint.security.config.js' }),
} as const;

// The first lintText call loads the parser and plugins, which takes
// seconds on a cold machine and used to time out the first case. Warm both
// once here, with a generous limit, so every case measures only the rules.
beforeAll(async () => {
  for (const eslint of Object.values(CONFIGS)) await eslint.lintText('export {};\n', { filePath: 'src/ui/probe.tsx' });
}, 60_000);

async function ruleIdsFor(eslint: ESLint, code: string, filePath = 'src/ui/probe.tsx'): Promise<string[]> {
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

const SECURITY_RULE_IDS = Object.keys(securityRules);

describe.each(Object.keys(CONFIGS) as Array<keyof typeof CONFIGS>)('ESLint security rules, %s config (SPEC-SECURITY §5)', (which) => {
  const eslint = CONFIGS[which];

  it.each(forbidden)('rejects %s', async (_label, snippet) => {
    const ids = await ruleIdsFor(eslint, `declare const name: string;\n${snippet}\n`);
    const security = ids.filter((id) => SECURITY_RULE_IDS.includes(id));
    expect(security.length, `expected a security error, got: ${ids.join(', ') || 'none'}`).toBeGreaterThan(0);
  });

  it('allows safe text rendering', async () => {
    const ids = await ruleIdsFor(
      eslint,
      'declare const name: string;\nconst el = document.createElement("span");\nel.textContent = name;\nsetTimeout(() => el.remove(), 10);\nexport const v = <span>{name}</span>;\n',
    );
    expect(ids).toEqual([]);
  });
});

describe('the two configs cannot drift', () => {
  it('the light config carries exactly the shared security rules and nothing else', () => {
    const withRules = lightConfig.filter((c) => 'rules' in c && c.rules);
    expect(withRules).toHaveLength(1);
    expect(withRules[0]!.rules).toBe(securityRules);
  });

  it('the light config has no type-aware parser options', () => {
    for (const c of lightConfig) {
      const po = ('languageOptions' in c ? c.languageOptions?.parserOptions : undefined) as Record<string, unknown> | undefined;
      expect(po?.project).toBeUndefined();
      expect(po?.projectService).toBeUndefined();
    }
  });

  it('the full config applies every shared security rule', () => {
    const merged = Object.assign({}, ...fullConfig.map((c) => ('rules' in c ? c.rules : {})));
    for (const [rule, setting] of Object.entries(securityRules)) expect(merged[rule], rule).toEqual(setting);
  });
});
