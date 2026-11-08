// ESLint flat config.
//
// Full lint, run in CI (`npm run check`). It includes the SPEC-SECURITY §5
// rules, which also run before every commit through the light config
// eslint.security.config.js on staged files.
// tools/eslint-security.test.ts proves each rule fires in both configs.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import { lintIgnores, securityRules } from './eslint.security-rules.js';

// The security rules live in eslint.security-rules.js, shared with the
// light pre-commit config (eslint.security.config.js).
export { securityRules };

export default tseslint.config(
  { ignores: lintIgnores },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      ...securityRules,
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
);
