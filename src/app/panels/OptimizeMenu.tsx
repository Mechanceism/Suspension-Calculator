/**
 * Round 6 (H3), round 7; round 38 (U4): the Optimize tab. Three optimizers, one shown at a time: the active corner's
 * design, the whole car (every design together), and the tests' (until they pass, quicker, wider). On the left what it
 * works with (goals, load cases, limits), on the right its run: the button, progress, result, Apply / Undo, what matters
 * most. The Optimize window (Window menu) is both in one, to have beside another tab. A run goes on with either closed.
 */
import { useApp, rootOf, CORNER_NAMES } from '../store';
import { CORNER_IDS } from '../../core/vehicle/vehicle';
import { useOptimizeMenu, type OptimizeMenuTab } from '../optimizeMenuStore';
import { CornerOptimizeRun, CornerOptimizeSettings, VehicleOptimizeRun, VehicleOptimizeSettings, VehicleWhatMatters } from './OptimizePanel';
import { TestsOptimizeRun, TestsOptimizerSettings, RateTuningSettings } from './TestsPanels';

/** Which optimizer: the corner's, the whole car's, the tests'. */
export function OptimizerPicker() {
  const tab = useOptimizeMenu((s) => s.tab);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const one = (id: OptimizeMenuTab, label: string, title: string) => (
    <button role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => useOptimizeMenu.setState({ tab: id })} title={title}>{label}</button>
  );
  return (
    <nav className="tabs" role="tablist" aria-label="Optimizer">
      {one('corner', `Corner (${root})`, "The active corner's design on its own: its geometry through the travel")}
      {one('vehicle', 'Whole car', 'Every corner design together, judged by the whole car in the load cases')}
      {one('tests', 'Tests', 'Drive the tests, move the design, drive them again: until they pass, or quicker')}
    </nav>
  );
}

/** What the optimizer shown works with. */
export function OptimizeSettings() {
  const tab = useOptimizeMenu((s) => s.tab);
  return tab === 'corner' ? <><OptimizeCornerPicker /><CornerOptimizeSettings /></>
    : tab === 'vehicle' ? <VehicleOptimizeSettings />
      : <><TestsOptimizerSettings /><RateTuningSettings /><VehicleOptimizeSettings /></>;
}
/** Its run and result. */
export function OptimizeRun() {
  const tab = useOptimizeMenu((s) => s.tab);
  return tab === 'corner' ? <CornerOptimizeRun /> : tab === 'vehicle' ? <><VehicleOptimizeRun /><VehicleWhatMatters /></> : <TestsOptimizeRun />;
}

/** The window: both, the run first. */
export function OptimizeWindow() {
  const tab = useOptimizeMenu((s) => s.tab);
  return (
    <div className="optimize-window">
      <OptimizerPicker />
      <div key={tab} className="optimize-menu-body"><OptimizeRun /><OptimizeSettings /></div>
    </div>
  );
}

/** The corner whose design's optimizer is shown (the app's active corner — the same as Design's). */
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
