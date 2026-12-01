// The app's version, for the footer line (ADR 0017). package.json is the one
// source: tauri.conf.json reads its "version" from there too, so the window
// and the installed app never disagree. A named import, so the bundle keeps
// this one field and nothing else from package.json.
import { version } from '../../package.json';

export const APP_VERSION: string = version;
