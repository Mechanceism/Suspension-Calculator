/**
 * Round 38, step 3: what the search box can do besides finding a setting: every menu's commands, the tabs, the windows
 * and layouts, what the views draw, the parts. (The menus' own live here too where they need the menu: `offer`.)
 */
import { useApp, activePointKeys, forCorner, layoutOf, POINT_NAMES, type ComponentId, type Workspace } from './store';
import { componentDefs, pointLabel } from './components';
import { switchWorkspace } from './viewport/SafeHtml';
import { undo, redo } from './history';
import { useUnits, type UnitSystem } from './units';
import { PRESETS, type WinId } from './windows/layout';
import { applyPreset, applyLayout, openWindow, useWindows } from './windows/windowStore';
import { setNodesOn } from './nodes/nodeViewStore';
import { openLiveLink } from './panels/LiveLinkDialog';
import { openAiLink } from './panels/AiLinkDialog';
import { openOptimizeSettings, type OptimizeTopic } from './optimizeMenuStore';
import { SHOWN_PARTS, SHOWN_MARKS } from './viewItems';

export interface Command { label: string; where: string; run: () => void; keywords?: string; keys?: string }

const offered = new Map<string, Command[]>();
/** A menu's commands, kept up to date by the menu (they need its file pickers and dialogs). */
export const offer = (menu: string, list: Command[]) => { offered.set(menu, list); };

const TABS: [Workspace, string, string?][] = [
  ['corner', 'One corner'], ['vehicle', 'Whole car', 'vehicle'], ['tests', 'Tests'], ['optimize', 'Optimize', 'improve goals'], ['aero', 'Aero', 'wind tunnel openfoam cfd'], ['compare', 'Results', 'compare'],
];
const WINDOWS: [WinId, string][] = [['inputs', 'Inputs'], ['results', 'Results'], ['curves', 'Curves'], ['view', '3D view'], ['motion', 'Motion'], ['nodes', 'Nodes'], ['console', 'Console'], ['optimize', 'Optimize'], ['strength', 'Part strengths']];

/** The commands for the app as it is now (a part's name follows the suspension type, a "Show…" what is shown). */
export function commands(): Command[] {
  const s = useApp.getState(), set = s.set;
  const out: Command[] = [];
  const add = (where: string, label: string, run: () => void, more: Pick<Command, 'keywords' | 'keys'> = {}) => { out.push({ where, label, run, ...more }); };
  for (const [id, label, keywords] of TABS) add('Tab', `Go to ${label}`, () => switchWorkspace(id), { keywords });
  add('Edit', 'Undo', undo, { keys: 'Ctrl+Z' });
  add('Edit', 'Redo', redo, { keys: 'Ctrl+Y' });
  add('Edit', 'Measure between two points', () => { if (!['corner', 'vehicle'].includes(s.workspace)) switchWorkspace('corner'); useApp.getState().toggleMeasure(); }, { keys: 'M', keywords: 'distance ruler angle dimension' });
  for (const [, list] of offered) out.push(...list);
  // The view.
  add('View', 'Fit everything in view', () => s.focusOn('corner'), { keywords: 'zoom center' });
  add('View', 'Show the nodes', () => setNodesOn(true), { keywords: 'node editor' });
  add('View', 'Show the 3D view', () => setNodesOn(false));
  for (const c of [...SHOWN_PARTS, ...SHOWN_MARKS]) add('View', `${s.visibility[c.key] ? 'Hide' : 'Show'}: ${c.label}`, () => s.toggleVisibility(c.key));
  const flip = (key: 'trails' | 'ghosts' | 'followFocus' | 'simpleTire' | 'gripColors' | 'wheelSpin', label: string) => add('View', `${s[key] ? 'Turn off' : 'Turn on'}: ${label}`, () => set(key, !s[key]));
  flip('trails', 'motion trails'); flip('ghosts', 'ghost at the travel limits'); flip('followFocus', 'camera follows the focused part');
  flip('simpleTire', 'plain cylinder tire'); flip('gripColors', 'tire colours'); flip('wheelSpin', 'wheels turn in playback');
  // Windows and layouts.
  for (const [id, label] of WINDOWS) add('Window', `Open ${label}`, () => { if (id === 'curves' && s.workspace !== 'corner') switchWorkspace('corner'); openWindow(id); });
  for (const p of PRESETS) add('Window layout', p.label, () => applyPreset(p.id), { keywords: 'layout arrange reset' });
  for (const x of useWindows.getState().saved) add('Window layout', x.name, () => applyLayout(x.layout), { keywords: 'layout' });
  // Linking, optimizing, units.
  add('Linking', 'Blender…', () => openLiveLink('blender'), { keywords: 'link connect add-on' });
  add('Linking', 'Fusion 360…', () => openLiveLink('fusion'), { keywords: 'link connect add-in cad' });
  add('Linking', 'AI…', () => openAiLink(), { keywords: 'link connect claude mcp' });
  add('Optimize', 'Optimize this corner', () => openOptimizeSettings('corner'));
  add('Optimize', 'Optimize the whole car', () => openOptimizeSettings('vehicle'));
  add('Optimize', 'Optimize for the tests', () => openOptimizeSettings('tests'), { keywords: 'improve lap time' });
  for (const [id, label] of [['goals', 'Goals'], ['cases', 'Load cases'], ['limits', 'Limits'], ['search', 'How it searches']] as [OptimizeTopic, string][]) add('Optimize', `Optimizer: ${label}`, () => openOptimizeSettings('vehicle', id));
  add('Optimize', 'Optimizer: springs & dampers over time', () => openOptimizeSettings('tests', 'rates'), { keywords: 'tune rates' });
  for (const [id, label] of [['metric', 'Metric'], ['imperial', 'Imperial']] as [UnitSystem, string][]) add('Units', label, () => useUnits.getState().setSystem(id), { keywords: id === 'metric' ? 'mm kg newton' : 'inch lb psi' });
  // The parts and joints of the corner being edited: picked, in the Inspector.
  const { geom, activeCorner } = s, kind = geom.kind ?? 'doubleWishbone', layout = layoutOf(geom);
  const pick = (what: Parameters<typeof s.select>[0]) => () => { if (s.workspace !== 'corner') switchWorkspace('corner'); openWindow('inputs'); useApp.getState().select(what); };
  const defs = componentDefs(geom.damperArm, geom.kind, layout, geom.pushrodOn ?? 'lca', geom.steerMechanism ?? 'rack', !!geom.steeredAxle, geom.second);
  for (const id of Object.keys(defs) as ComponentId[]) if (!defs[id].absent) add(`Part of ${activeCorner}`, defs[id].label, pick({ kind: 'component', id }), { keywords: 'select pick inspector' });
  for (const k of activePointKeys(kind, layout, geom.steerMechanism, geom.steeredAxle, geom.second)) add(`Joint of ${activeCorner}`, pointLabel(k, geom.kind, layout), pick({ kind: 'point', id: k }), { keywords: `select pick point ${forCorner(activeCorner, POINT_NAMES[k])}` });
  return out;
}
