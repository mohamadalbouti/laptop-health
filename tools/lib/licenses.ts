// Third-party licenses (ADR 0027): pure parts, tested in licenses.test.ts.
// tools/gen-notices.ts reads cargo, the crates' files and the real bundle.

export interface Policy {
  /** SPDX ids any package may have. */
  allowed: readonly string[];
  /** The only packages that may be under MPL-2.0 (unmodified, source linked). */
  mplPackages: readonly string[];
  /** Packages that ship no license file -> text in packaging/licenses/. */
  missingTexts: Readonly<Record<string, string>>;
  /** Code carried inside a package or added by the compiler. */
  inside: ReadonlyArray<{ name: string; version: string; license: string; source: string; texts: readonly string[]; carriedBy?: string }>;
}

export interface Pkg {
  name: string;
  version: string;
  /** SPDX expression as the package declares it; null when it declares none. */
  license: string | null;
  source: string;
}

export interface Notices {
  packages: Array<{ name: string; version: string; license: string; source: string; texts: number[] }>;
  texts: string[];
}

const ID = /^[A-Za-z0-9][A-Za-z0-9.+-]*$/;

/**
 * Whether an SPDX expression can be met with `ok` licenses only: one side of
 * an OR is enough, every side of an AND is needed. `/` is cargo's old way to
 * write OR. Anything that does not parse is refused.
 */
export function licenseAllowed(expression: string | null, ok: (id: string) => boolean): boolean {
  if (!expression) return false;
  const tokens = expression.replace(/\//g, ' OR ').match(/[()]|[^\s()]+/g) ?? [];
  let i = 0;
  let bad = false;
  const atom = (): boolean => {
    const tok = tokens[i++];
    if (tok === '(') {
      const v = or();
      if (tokens[i++] !== ')') bad = true;
      return v;
    }
    if (tok === undefined || !ID.test(tok) || /^(?:AND|OR|WITH)$/i.test(tok)) {
      bad = true;
      return false;
    }
    if (tokens[i] !== 'WITH') return ok(tok);
    const exception = tokens[i + 1];
    i += 2;
    if (exception === undefined || !ID.test(exception)) bad = true;
    return ok(`${tok} WITH ${exception}`);
  };
  const and = (): boolean => {
    let v = atom();
    while (tokens[i] === 'AND') {
      i++;
      v = atom() && v;
    }
    return v;
  };
  const or = (): boolean => {
    let v = and();
    while (tokens[i] === 'OR') {
      i++;
      v = and() || v;
    }
    return v;
  };
  const v = or();
  return v && !bad && i === tokens.length;
}

/** One problem per package whose license the policy does not allow. */
export function checkLicenses(pkgs: readonly Pkg[], policy: Policy): string[] {
  return pkgs
    .filter((p) => !licenseAllowed(p.license, (id) => policy.allowed.includes(id) || (id === 'MPL-2.0' && policy.mplPackages.includes(p.name))))
    .map((p) => `${p.name} ${p.version}: ${p.license ? `license "${p.license}" is not allowed` : 'declares no license'} (ADR 0027)`);
}

/** License files in a package's own folder. */
export const isLicenseFile = (name: string): boolean => !/\.(?:rs|[cm]?[jt]s|json|toml)$/i.test(name) && /^(?:licen[sc]es?|copying|copyright|notice|unlicense)(?:[-._].*)?$/i.test(name);

/** LF, no BOM, no form feeds or other control characters, no trailing space. */
export function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- license files carry form feeds
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]|\p{Cf}/gu, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/^\n+|\n+$/g, '');
}

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Each text once; packages sorted by name and version. */
export function buildNotices(entries: ReadonlyArray<Pkg & { texts: readonly string[] }>): Notices {
  const texts: string[] = [];
  const index = new Map<string, number>();
  const packages = [...entries]
    .sort((a, b) => byCode(a.name.toLowerCase(), b.name.toLowerCase()) || byCode(a.version, b.version))
    .map((e) => {
      // A pointer ("see LICENSE-MIT") is not a license text; 0BSD, the shortest, is over 500.
      if (!e.texts.some((x) => x.length >= 500)) throw new Error(`${e.name} ${e.version}: no license text`);
      const ids = e.texts.map((x) => {
        const known = index.get(x);
        if (known !== undefined) return known;
        index.set(x, texts.push(x) - 1);
        return texts.length - 1;
      });
      return { name: e.name, version: e.version, license: e.license ?? '', source: e.source, texts: [...new Set(ids)] };
    });
  return { packages, texts };
}

/** THIRD-PARTY-NOTICES.txt, the copy inside the MSIX package. */
export function noticesText(n: Notices): string {
  const line = '='.repeat(78);
  return [
    'SpecFit - third-party notices',
    '',
    'SpecFit contains the components below. Each is under its own license; the',
    'number after "Texts" is the license text further down. Components under',
    'MPL-2.0 are used unmodified; their source code is at the address given.',
    '',
    ...n.packages.flatMap((p) => [`${p.name} ${p.version}`, `  License: ${p.license}`, `  Source: ${p.source}`, `  Texts: ${p.texts.map((i) => i + 1).join(', ')}`, '']),
    ...n.texts.flatMap((x, i) => [line, `Text ${i + 1}`, line, '', x, '']),
  ].join('\n');
}
