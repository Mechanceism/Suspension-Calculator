import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { loadEngine } from '../sim/load';
import { call, isDesktop } from './desktop/desktop';
import { addDoc } from './windows/docs';
import { startTips } from './tips';
import { asAnApp } from './desktop/asAnApp';
import { restoreSettings } from './desktop/dataFolder';
import './styles.css';

// Round 48, C2: a page opened as one of Improve's other starts (a hidden frame, `?start=<n>`) runs only that: no window
// of its own, no settings put back or saved, and the engine work of the page that runs it left alone.
const asStart = new URLSearchParams(location.search).has('start') && window.parent !== window;

if (!asStart) {
  addDoc(document);
  startTips();
  if (isDesktop()) asAnApp();
  // In the desktop app, work started before the page was loaded again has nobody to tell: stop it.
  if (isDesktop()) void call('sim_stop_all').catch(() => undefined);
}
// The simulation engine first: the app's own modules may ask it things as they load.
const root = createRoot(document.getElementById('root')!);
if (asStart) {
  void loadEngine().then(() => import('./startFrame')).then(
    ({ runAsStart }) => runAsStart(),
    (e: unknown) => { try { parent.postMessage({ type: 'done', tree: [], log: [], outcome: 'error', error: e instanceof Error ? e.message : String(e) }, location.origin); } catch { /* (gone) */ } },
  );
} else {
  // Round 47, B2: the settings kept in the data folder put back first, if the window's storage lost them (the app's
  // modules read theirs as they load).
  restoreSettings().then(loadEngine).then(() => import('./App')).then(
    ({ App }) => root.render(<StrictMode><App /></StrictMode>),
    (e: unknown) => root.render(<p style={{ padding: 24 }}>The app could not start: {e instanceof Error ? e.message : String(e)}</p>),
  );
}
