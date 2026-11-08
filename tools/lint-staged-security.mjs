// Pre-commit: SPEC-SECURITY §5 rules on the staged files only.
//
// Lints the STAGED content (the blobs in the index), not the working copy,
// so a forbidden sink that is staged but removed from the working copy is
// still caught. One process, light config (eslint.security.config.js): no
// project-wide parse, no type information, no rule sets besides security.
//
// Cost is almost all fixed start-up: loading ESLint and the TypeScript
// parser (which loads the TypeScript compiler) is ~1 s on a typical
// laptop; linting the staged files adds milliseconds. Exactly two git
// processes, whatever the number of files (process start-up is slow on
// Windows): one to list the staged blobs, one to read them all.
//
// Plain .mjs on purpose: no tsx start-up cost in the gate.
// Usage: node tools/lint-staged-security.mjs [--all]
//   --all  lint every tracked file as it is on disk (for measuring)

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';

const LINTABLE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const git = (args, input) =>
  execFileSync('git', args, { input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit'] });

/** Staged files as [path, blob sha]; added, copied, modified or renamed. */
function stagedBlobs() {
  // --raw -z: ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0"
  // (renames and copies carry a second path; the last one is the new name).
  const fields = git(['diff', '--cached', '--raw', '-z', '--no-abbrev', '--diff-filter=ACMR']).toString('utf8').split('\0');
  const out = [];
  for (let i = 0; i < fields.length; i++) {
    const head = fields[i];
    if (!head || !head.startsWith(':')) continue;
    const [, , , sha, status] = head.slice(1).split(' ');
    const paths = /^[RC]/.test(status ?? '') ? 2 : 1;
    const path = fields[i + paths];
    i += paths;
    if (sha && path && LINTABLE.test(path)) out.push([path, sha]);
  }
  return out;
}

/** Read many blobs with one `git cat-file --batch`. */
function readBlobs(shas) {
  const buf = git(['cat-file', '--batch'], `${shas.join('\n')}\n`);
  const texts = [];
  let pos = 0;
  for (let n = 0; n < shas.length; n++) {
    const eol = buf.indexOf(0x0a, pos);
    const [, type, size] = buf.subarray(pos, eol).toString('utf8').split(' ');
    if (type !== 'blob') throw new Error(`git cat-file: unexpected object for ${shas[n]}`);
    const start = eol + 1;
    const end = start + Number(size);
    texts.push(buf.subarray(start, end).toString('utf8'));
    pos = end + 1; // trailing newline after each object
  }
  return texts;
}

const all = process.argv.includes('--all');
let files;
let texts;
if (all) {
  files = git(['ls-files', '-z']).toString('utf8').split('\0').filter((f) => f && LINTABLE.test(f));
  texts = files.map((f) => readFileSync(f, 'utf8'));
} else {
  const staged = stagedBlobs();
  files = staged.map(([path]) => path);
  texts = staged.length > 0 ? readBlobs(staged.map(([, sha]) => sha)) : [];
}

if (files.length === 0) process.exit(0);

// Loaded only when there is something to lint: a docs-only commit costs
// two git calls and nothing else.
const { ESLint } = await import('eslint');
const eslint = new ESLint({ overrideConfigFile: 'eslint.security.config.js' });
const results = [];
for (let i = 0; i < files.length; i++) {
  results.push(...(await eslint.lintText(texts[i], { filePath: files[i], warnIgnored: false })));
}

const failing = results.filter((r) => r.errorCount > 0 || r.fatalErrorCount > 0);
if (failing.length > 0) {
  const formatter = await eslint.loadFormatter('stylish');
  process.stderr.write(await formatter.format(failing));
  process.stderr.write('\nSPEC-SECURITY §5: forbidden sink in staged code. Fix it before committing.\n');
  process.exit(1);
}
