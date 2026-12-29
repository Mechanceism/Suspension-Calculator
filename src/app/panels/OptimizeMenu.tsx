/**
 * Round 6 (H3), round 7: the Optimize menu (top bar) — the optimizers in one place, opened when needed rather than
 * always on screen. Two tabs, each its run (button, progress, result, Apply / Undo) first, then its settings:
 *  - Whole car: the vehicle optimizer — its goals, load cases, free coordinates, adjustments and limits (what the
 *    Tests optimizer moves and stays within too), the Tests optimizer's own options, the springs & dampers tuning's
 *    (round 10, L4k), and what matters most.
 *  - Corner: the active corner design's optimizer, with a corner picker of its own.
 * It opens at the tab for the page you are on, over the view; round 38 (U2): it is a window like the others — moved,
 * sized, put in the grid or on another screen. A run goes on with it closed.
 */
import { useApp, rootOf, CORNER_NAMES } from '../store';
import { CORNER_IDS } from '../../core/vehicle/vehicle';
import { useOptimizeMenu, toggleOptimizeMenu } from '../optimizeMenuStore';
import { useWindows, winShown } from '../windows/windowStore';
import { CornerOptimizeRun, CornerOptimizeSettings, VehicleOptimizeRun, VehicleOptimizeSettings, VehicleWhatMatters } from './OptimizePanel';
import { TestsOptimizerSettings, RateTuningSettings } from './TestsPanels';

/** The top bar's button: opens the window, or closes it. */
export function OptimizeButton() {
  const open = useWindows((s) => winShown(s, 'optimize'));
  const workspace = useApp((s) => s.workspace);
  return (
    <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => toggleOptimizeMenu(workspace)} aria-pressed={open}
      title="The optimizers: run them, and their settings (goals, what may move and how far, load cases, limits)">Optimize</button>
  );
}

export function OptimizeWindow() {
  const tab = useOptimizeMenu((s) => s.tab);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  return (
    <div className="optimize-window">
      <nav className="seg-switch" role="tablist" aria-label="Optimizer">
        <button role="tab" aria-selected={tab === 'vehicle'} className={`chip${tab === 'vehicle' ? ' on' : ''}`} onClick={() => useOptimizeMenu.setState({ tab: 'vehicle' })}
          title="Every corner design together, and what the Tests optimizer moves and stays within">Whole car (Vehicle + Tests)</button>
        <button role="tab" aria-selected={tab === 'corner'} className={`chip${tab === 'corner' ? ' on' : ''}`} onClick={() => useOptimizeMenu.setState({ tab: 'corner' })}
          title="The active corner's design on its own">Corner ({root} design)</button>
      </nav>
      <div key={tab} className="optimize-menu-body">
        {tab === 'vehicle'
          ? <><VehicleOptimizeRun /><VehicleOptimizeSettings extra={<><TestsOptimizerSettings /><RateTuningSettings /></>} /><VehicleWhatMatters /></>
          : <><OptimizeCornerPicker /><CornerOptimizeRun /><CornerOptimizeSettings /></>}
      </div>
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
