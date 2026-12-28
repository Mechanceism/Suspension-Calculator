import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { loadEngine } from '../sim/load';
import './styles.css';

// The simulation engine first: the app's own modules may ask it things as they load.
const root = createRoot(document.getElementById('root')!);
loadEngine().then(() => import('./App')).then(
  ({ App }) => root.render(<StrictMode><App /></StrictMode>),
  (e: unknown) => root.render(<p style={{ padding: 24 }}>The app could not start: {e instanceof Error ? e.message : String(e)}</p>),
);
