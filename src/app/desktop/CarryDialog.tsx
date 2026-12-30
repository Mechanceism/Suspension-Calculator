/** Round 35, T2: File → *Bring over from the browser…* (desktop): asks, waits for the browser, says what came. */
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { carryFromBrowser, stopCarry } from './carry';
import { confirmDiscard, useDirtyParts } from '../fileActions';

type State = { open: boolean; step: 'ask' | 'waiting' | 'done'; text: string | null; error: string | null };
const CLOSED: State = { open: false, step: 'ask', text: null, error: null };
const useCarry = create<State>(() => CLOSED);
export const openCarry = () => useCarry.setState({ ...CLOSED, open: true });

export function CarryDialog() {
  const s = useCarry();
  const parts = useDirtyParts();
  const go = async () => {
    // (The page starts again with the settings that came: anything unsaved would be lost then.)
    if (!await confirmDiscard(parts)) return;
    useCarry.setState({ step: 'waiting', error: null });
    try {
      const r = await carryFromBrowser();
      if (!useCarry.getState().open) return;
      if (!r) { useCarry.setState({ step: 'ask', error: 'Nothing came from the browser.' }); return; }
      useCarry.setState({ step: 'done', text: `${r.projects} project${r.projects === 1 ? '' : 's'} brought over${r.projects ? ' (File → Recents; their files are in Documents\\Suspension Calculator)' : ''}, and your settings.` });
    } catch (e) { useCarry.setState({ step: 'ask', error: (e as Error).message }); }
  };
  const close = () => {
    if (s.step === 'waiting') void stopCarry();
    if (s.step === 'done') { location.reload(); return; }
    useCarry.setState(CLOSED);
  };
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!s.open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') latest.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s.open]);
  if (!s.open) return null;
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label="Bring over from the browser">
        <h3>Bring over from the browser</h3>
        {s.step === 'ask' && <>
          <p>Copies the projects and settings that the browser version of this app keeps on this computer. They stay in the browser too.</p>
          <p className="hint">Your browser opens a page for a moment. Close the browser version first if it’s running. Projects become files; your settings here are replaced.</p>
        </>}
        {s.step === 'waiting' && <p role="status">Waiting for the browser… If you used another browser than the one that opened, open <code>http://localhost:5173</code> in that one.</p>}
        {s.step === 'done' && <p role="status">{s.text}</p>}
        {s.error && <p className="warn-text" role="alert">{s.error}</p>}
        <div className="modal-actions">
          <button onClick={close}>{s.step === 'done' ? 'Close' : 'Cancel'}</button>
          {s.step === 'ask' && <button className="primary" onClick={() => { void go(); }}>Bring over</button>}
        </div>
      </div>
    </div>
  );
}
