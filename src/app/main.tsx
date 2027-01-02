import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { loadEngine } from '../sim/load';
import { call, isDesktop } from './desktop/desktop';
import { addDoc } from './windows/docs';
import { startTips } from './tips';
import { asAnApp } from './desktop/asAnApp';
import { restoreSettings } from './desktop/dataFolder';
import './styles.css';

addDoc(document);
startTips();
if (isDesktop()) asAnApp();

// In the desktop app, work started before the page was loaded again has nobody to tell: stop it.
if (isDesktop()) void call('sim_stop_all').catch(() => undefined);
// The simulation engine first: the app's own modules may ask it things as they load.
const root = createRoot(document.getElementById('root')!);
// Round 47, B2: the settings kept in the data folder put back first, if the window's storage lost them (the app's
// modules read theirs as they load).
restoreSettings().then(loadEngine).then(() => import('./App')).then(
  ({ App }) => root.render(<StrictMode><App /></StrictMode>),
  (e: unknown) => root.render(<p style={{ padding: 24 }}>The app could not start: {e instanceof Error ? e.message : String(e)}</p>),
);
