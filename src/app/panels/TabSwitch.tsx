/**
 * Round 38 (U4): the tabs at the top's middle: Design (one corner with the chassis held, or the whole car: two pages, one
 * click each), Tests, Optimize, Aero, Results.
 */
import { useApp, type Workspace } from '../store';
import { switchWorkspace } from '../viewport/SafeHtml';

const DESIGN: [Workspace, string, string][] = [
  ['corner', 'One corner', 'Design one corner with the chassis held: its points, springs and motion'],
  ['vehicle', 'Whole car', 'The four corners together: weight, tires, brakes, powertrain, how it sits and leans'],
];
const TABS: [Workspace, string, string][] = [
  ['tests', 'Tests', 'Chains of driving segments run on the whole car'],
  ['optimize', 'Optimize', 'Let the app move the design to meet your goals: a corner, the whole car, or the tests'],
  ['aero', 'Aero', 'Drag and downforce, and the wind tunnel (OpenFOAM) that works them out'],
  ['compare', 'Results', "The current design's results — vehicles, tests, setup character, strength — on their own, or beside snapshots and other cars"],
];

export function TabSwitch() {
  const now = useApp((s) => s.workspace);
  const tab = ([id, label, title]: [Workspace, string, string]) => (
    <button key={id} role="tab" aria-selected={now === id} className={now === id ? 'on' : ''} onClick={() => switchWorkspace(id)} title={title}>{label}</button>
  );
  return (
    <nav className="workspace-switch" role="tablist" aria-label="Tabs">
      <span className={`design-tabs${now === 'corner' || now === 'vehicle' ? ' on' : ''}`}><span className="design-name">Design</span>{DESIGN.map(tab)}</span>
      {TABS.map(tab)}
    </nav>
  );
}
