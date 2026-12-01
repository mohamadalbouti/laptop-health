// Builds the UI into dist/ for Tauri (ADR 0001, ADR 0014 §B). No dev
// server is used: `tauri dev` serves the built dist/ (no devUrl, no ws:).
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/ui',
  base: './',
  plugins: [preact()],
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
    target: 'es2022',
    // The polyfill injects an inline script, which the CSP refuses.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    sourcemap: false,
  },
});
