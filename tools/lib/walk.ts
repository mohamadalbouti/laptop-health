import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Recursively list files under `root`, skipping directories named in `skipDirs`. */
export function walk(root: string, skipDirs: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return out; // missing directory: nothing to scan
  }
  for (const name of entries) {
    const full = join(root, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!skipDirs.has(name)) out.push(...walk(full, skipDirs));
    } else {
      out.push(full);
    }
  }
  return out;
}

/** Repo-relative path with forward slashes, for stable messages. */
export function rel(path: string): string {
  return relative(process.cwd(), path).split(sep).join('/');
}

export function fail(problems: string[], title: string): never | void {
  if (problems.length === 0) {
    console.log(`✓ ${title}`);
    return;
  }
  console.error(`✗ ${title} — ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
