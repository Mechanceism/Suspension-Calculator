/** Round 38, step 4: the desktop window's own title bar: minimise, maximise and close, in the top bar's corner. */
import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isDesktop } from './desktop';

const quiet = (p: Promise<unknown>) => { void p.catch(() => undefined); };

export function WindowButtons() {
  const [max, setMax] = useState(false);
  useEffect(() => {
    if (!isDesktop()) return;
    const w = getCurrentWindow();
    const look = () => { w.isMaximized().then(setMax, () => undefined); };
    look();
    const off = w.onResized(look);
    return () => { quiet(off.then((f) => f())); };
  }, []);
  if (!isDesktop()) return null;
  const w = getCurrentWindow();
  return (
    <div className="window-buttons">
      <button onClick={() => quiet(w.minimize())} aria-label="Minimise"><svg viewBox="0 0 12 12"><path d="M1.5 6.5h9" /></svg></button>
      <button onClick={() => quiet(w.toggleMaximize())} aria-label={max ? 'Restore' : 'Maximise'}>
        <svg viewBox="0 0 12 12">{max ? <path d="M1.5 3.5h7v7h-7zM3.5 3.5v-2h7v7h-2" /> : <path d="M1.5 1.5h9v9h-9z" />}</svg>
      </button>
      <button className="close" onClick={() => quiet(w.close())} aria-label="Close"><svg viewBox="0 0 12 12"><path d="M1.5 1.5l9 9M10.5 1.5l-9 9" /></svg></button>
    </div>
  );
}
