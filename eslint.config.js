// ESLint flat config.
//
// The "security" block enforces docs/SPEC-SECURITY.md §5: no HTML-string
// sinks and no string-to-code anywhere in the codebase. These are errors,
// not warnings, so `npm run check` (pre-commit) and CI fail on them.
// tools/eslint-security.test.ts proves each rule actually fires.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const HTML_SINK_MSG =
  'Forbidden by SPEC-SECURITY §5: system strings are attacker-controlled. Render text nodes (JSX) instead.';
const CODE_FROM_STRING_MSG = 'Forbidden by SPEC-SECURITY §5: no string-to-code execution.';

export const securityRules = {
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  'no-script-url': 'error',
  'no-restricted-properties': [
    'error',
    { property: 'innerHTML', message: HTML_SINK_MSG },
    { property: 'outerHTML', message: HTML_SINK_MSG },
    { property: 'insertAdjacentHTML', message: HTML_SINK_MSG },
    { property: 'createContextualFragment', message: HTML_SINK_MSG },
    { object: 'document', property: 'write', message: HTML_SINK_MSG },
    { object: 'document', property: 'writeln', message: HTML_SINK_MSG },
    { property: 'execScript', message: CODE_FROM_STRING_MSG },
  ],
  'no-restricted-syntax': [
    'error',
    {
      selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
      message: HTML_SINK_MSG,
    },
    {
      selector: "Property[key.name='dangerouslySetInnerHTML']",
      message: HTML_SINK_MSG,
    },
    {
      selector:
        "CallExpression[callee.name=/^(setTimeout|setInterval)$/][arguments.0.type=/^(Literal|TemplateLiteral|BinaryExpression)$/]",
      message: CODE_FROM_STRING_MSG,
    },
    {
      selector:
        "CallExpression[callee.property.name=/^(setTimeout|setInterval)$/][arguments.0.type=/^(Literal|TemplateLiteral|BinaryExpression)$/]",
      message: CODE_FROM_STRING_MSG,
    },
  ],
};

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'reference/**',
      'src-tauri/target/**',
      'schema/snapshot.json',
      'coverage/**',
    ],
  },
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
