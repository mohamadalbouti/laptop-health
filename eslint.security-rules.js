// SPEC-SECURITY §5: no HTML-string sinks and no string-to-code anywhere.
// The single source of these rules, used by:
//   - eslint.config.js           full lint, CI
//   - eslint.security.config.js  light lint of staged files, pre-commit gate
// Every rule here is syntactic (no type information), so the light config
// can run it without building a TypeScript program.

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

export const lintIgnores = [
  'node_modules/**',
  'dist/**',
  'reference/**',
  'src-tauri/target/**',
  'schema/snapshot.json',
  'coverage/**',
];
