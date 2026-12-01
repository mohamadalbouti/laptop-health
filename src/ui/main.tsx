import { render } from 'preact';
import { App } from './App.tsx';
import { tauriBridge } from './bridge.ts';

const root = document.getElementById('app');
if (root) {
  void tauriBridge().then((bridge) => render(<App bridge={bridge} />, root));
}
