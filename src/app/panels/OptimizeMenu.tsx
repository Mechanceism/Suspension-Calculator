/**
 * Round 6 (H3): the Optimize menu (top bar) — every optimizer setting in one place, opened when needed rather than
 * always on screen. Two tabs:
 *  - Whole car: the vehicle optimizer's goals, load cases, free coordinates, adjustments and limits — what Vehicle →
 *    Optimize runs with and what the Tests optimizer moves and stays within — plus the Tests optimizer's own options.
 *  - Corner: the active corner design's optimizer (Corner → Optimize), with a corner picker of its own.
 * The pages keep their run buttons and a "Settings…" link here. It stays open while the car is worked on (a corner
 * picked, the view turned): it closes with ✕, Esc, its button, or another top-bar menu opened.
 */
import { useEffect, useRef } from 'react';
import { useApp, rootOf, CORNER_NAMES } from '../store';
import { CORNER_IDS } from '../../core/vehicle/vehicle';
import { useOptimizeMenu } from '../optimizeMenuStore';
import { CornerOptimizeSettings, VehicleOptimizeSettings } from './OptimizePanel';
import { TestsOptimizerSettings } from './TestsPanels';

export function OptimizeMenu() {
  const { open, tab } = useOptimizeMenu();
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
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
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => useOptimizeMenu.setState({ open: !open })} aria-haspopup="dialog" aria-expanded={open}
        title="The optimizers' settings: goals, what may move and how far, load cases, limits">Optimize</button>
      {open && (
        <div className="menu optimize-menu-panel" role="dialog" aria-label="Optimizer settings">
          <div className="optimize-menu-head">
            <nav className="seg-switch" role="tablist">
              <button role="tab" aria-selected={tab === 'vehicle'} className={`chip${tab === 'vehicle' ? ' on' : ''}`} onClick={() => useOptimizeMenu.setState({ tab: 'vehicle' })}
                title="Vehicle → Optimize, and what the Tests optimizer moves and stays within">Whole car (Vehicle + Tests)</button>
              <button role="tab" aria-selected={tab === 'corner'} className={`chip${tab === 'corner' ? ' on' : ''}`} onClick={() => useOptimizeMenu.setState({ tab: 'corner' })}
                title="Corner → Optimize: the active corner's design on its own">Corner ({root} design)</button>
            </nav>
            <button className="icon-btn" onClick={close} title="Close (Esc)">✕</button>
          </div>
          <div key={tab} className="optimize-menu-body">
            {tab === 'vehicle' ? <VehicleOptimizeSettings extra={<TestsOptimizerSettings />} /> : <><OptimizeCornerPicker /><CornerOptimizeSettings /></>}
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
