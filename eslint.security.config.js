// Light ESLint config for the pre-commit gate: the SPEC-SECURITY §5 rules
// only, on staged files only (tools/lint-staged-security.mjs).
//
// No parserOptions.project and no recommended rule sets: only the
// TypeScript parser (needed to read TS and TSX syntax) and the syntactic
// security rules. The full config (eslint.config.js) still runs everything
// in CI. A security hole is the last thing to find after a push.

import tsParser from '@typescript-eslint/parser';
import { lintIgnores, securityRules } from './eslint.security-rules.js';

export default [
  { ignores: lintIgnores },
  {
    files: ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2023,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    // Inline eslint-disable comments are ignored here: the security rules
    // have no exceptions (CLAUDE.md), and comments that name rules this
    // config does not load would otherwise be errors.
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
    rules: securityRules,
  },
];
