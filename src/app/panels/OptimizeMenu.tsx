/**
 * Round 6 (H3), round 7: the Optimize menu (top bar) — the optimizers in one place, opened when needed rather than
 * always on screen. Two tabs, each its run (button, progress, result, Apply / Undo) first, then its settings:
 *  - Whole car: the vehicle optimizer — its goals, load cases, free coordinates, adjustments and limits (what the
 *    Tests optimizer moves and stays within too), the Tests optimizer's own options, the springs & dampers tuning's
 *    (round 10, L4k), and what matters most.
 *  - Corner: the active corner design's optimizer, with a corner picker of its own.
 * It opens at the tab for the page you are on. It stays open while the car is worked on (a corner picked, the view
 * turned): it closes with ✕, Esc, its button, or another top-bar menu opened. A run goes on with it closed.
 */
import { useEffect, useRef } from 'react';
import { useApp, rootOf, CORNER_NAMES } from '../store';
import { CORNER_IDS } from '../../core/vehicle/vehicle';
import { useOptimizeMenu, toggleOptimizeMenu } from '../optimizeMenuStore';
import { CornerOptimizeRun, CornerOptimizeSettings, VehicleOptimizeRun, VehicleOptimizeSettings, VehicleWhatMatters } from './OptimizePanel';
import { TestsOptimizerSettings, RateTuningSettings } from './TestsPanels';

export function OptimizeMenu() {
  const { open, tab } = useOptimizeMenu();
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const workspace = useApp((s) => s.workspace);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => useOptimizeMenu.setState({ open: false });

  useEffect(() => {
    if (!open) return;
    // Closes when another top-bar menu is opened — not on any click outside it (round 6, H3: picking a corner, or
    // turning the view, to see what the settings do shut it).
    const out = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!ref.current?.contains(t) && t?.closest?.('.topbar .file-menu')) close();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', out);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', out); window.removeEventListener('keydown', esc); };
  }, [open]);

  return (
    <div className="file-menu optimize-menu" ref={ref}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => toggleOptimizeMenu(workspace)} aria-haspopup="dialog" aria-expanded={open}
        title="The optimizers: run them, and their settings (goals, what may move and how far, load cases, limits)">Optimize</button>
      {open && (
        <div className="menu optimize-menu-panel" role="dialog" aria-label="Optimizers">
          <div className="optimize-menu-head">
            <nav className="seg-switch" role="tablist">
              <button role="tab" aria-selected={tab === 'vehicle'} className={`chip${tab === 'vehicle' ? ' on' : ''}`} onClick={() => useOptimizeMenu.setState({ tab: 'vehicle' })}
                title="Every corner design together, and what the Tests optimizer moves and stays within">Whole car (Vehicle + Tests)</button>
              <button role="tab" aria-selected={tab === 'corner'} className={`chip${tab === 'corner' ? ' on' : ''}`} onClick={() => useOptimizeMenu.setState({ tab: 'corner' })}
                title="The active corner's design on its own">Corner ({root} design)</button>
            </nav>
            <button className="icon-btn" onClick={close} title="Close (Esc)">✕</button>
          </div>
          <div key={tab} className="optimize-menu-body">
            {tab === 'vehicle'
              ? <><VehicleOptimizeRun /><VehicleOptimizeSettings extra={<><TestsOptimizerSettings /><RateTuningSettings /></>} /><VehicleWhatMatters /></>
              : <><OptimizeCornerPicker /><CornerOptimizeRun /><CornerOptimizeSettings /></>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The corner whose design's optimizer is shown (the app's active corner — the same as the Corner tab's picker). */
export function OptimizeCornerPicker() {
  const active = useApp((s) => s.activeCorner);
  const links = useApp((s) => s.links);
  const setActiveCorner = useApp((s) => s.setActiveCorner);
  const root = rootOf(active, links);
  const shared = CORNER_IDS.filter((id) => rootOf(id, links) === root);
  return (
    <div className="optimize-corner">
      <div className="corner-picker" role="tablist" aria-label="Corner whose design is optimized">
        {CORNER_IDS.map((id) => (
          <button key={id} role="tab" aria-selected={id === active} className={id === active ? 'on' : rootOf(id, links) === root ? 'linked' : ''}
            onClick={() => setActiveCorner(id)} title={CORNER_NAMES[id]}>{id}</button>
        ))}
      </div>
      <p className="hint">
        {shared.length > 1 ? <>{shared.join(', ')} share one design ({root}): its optimizer is the same for each.</> : <>{CORNER_NAMES[active]} has its own design.</>}
      </p>
    </div>
  );
}
