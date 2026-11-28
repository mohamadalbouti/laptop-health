// Light / Dark / Auto (SPEC-WINDOWS-V1 §3). Auto is the default and follows
// Windows live: WebView2 reports the Windows app theme as
// prefers-color-scheme, and a change fires the media query's event.

export type Theme = 'auto' | 'light' | 'dark';
export const THEMES: readonly Theme[] = ['auto', 'light', 'dark'];

const QUERY = '(prefers-color-scheme: dark)';

/** The theme actually drawn. */
export const resolveTheme = (theme: Theme, systemDark: boolean): 'light' | 'dark' =>
  theme === 'auto' ? (systemDark ? 'dark' : 'light') : theme;

/**
 * Applies a theme to <html data-theme> and, for Auto, keeps following the
 * system. Returns the function that stops following it.
 */
export function applyTheme(theme: Theme, win: Window = window): () => void {
  const root = win.document.documentElement;
  const mq = typeof win.matchMedia === 'function' ? win.matchMedia(QUERY) : null;
  const draw = () => {
    root.dataset.theme = resolveTheme(theme, mq?.matches ?? false);
  };
  draw();
  if (theme !== 'auto' || !mq) return () => {};
  mq.addEventListener('change', draw);
  return () => mq.removeEventListener('change', draw);
}
