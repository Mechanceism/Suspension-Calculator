import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useOptimizeMenu, openOptimizeSettings, setOptimizeTopic, type OptimizeMenuTab, type OptimizeTopic } from '../src/app/optimizeMenuStore';
import { CornerOptimizeRun, VehicleOptimizeRun, VehicleWhatMatters, CornerFreeValues, VehicleFreeValues } from '../src/app/panels/OptimizePanel';
import { VehicleSidebar } from '../src/app/panels/VehiclePanels';
import { TirePanel } from '../src/app/panels/TirePanel';
import { LocksPanel } from '../src/app/panels/LocksPanel';
import { OptimizerPicker, OptimizeRun, OptimizeSettings, OptimizeWindow, OptimizeCornerPicker } from '../src/app/panels/OptimizeMenu';
import { useApp } from '../src/app/store';
import { shown } from './shown';

// Round 6 (H3), round 7: the optimizers in one place — the Optimize tab (round 38; a menu before).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const html = (c: (p: any) => ReturnType<typeof createElement> | null, props: object = {}) => renderToStaticMarkup(createElement(c, props));

const settingsAt = (tab: OptimizeMenuTab, topic: OptimizeTopic) => { setOptimizeTopic(tab, topic); shown(useOptimizeMenu, { tab, topic: useOptimizeMenu.getState().topic }); return html(OptimizeSettings); };

describe('the Optimize tab', () => {
  it('a page\'s link opens it at that optimizer; the three are one click apart, what they work with apart from their run', () => {
    for (const tab of ['corner', 'vehicle', 'tests'] as const) {
      useApp.setState({ workspace: 'tests' });
      openOptimizeSettings(tab);
      expect(useApp.getState().workspace).toBe('optimize');
      expect(useOptimizeMenu.getState().tab).toBe(tab);
    }
    useApp.setState({ workspace: 'corner' });
    useOptimizeMenu.setState({ tab: 'vehicle' });
    for (const t of ['Corner (FL)', '>Whole car<', '>Tests<']) expect(html(OptimizerPicker)).toContain(t);
    const settings = settingsAt('vehicle', 'cases'), run = html(OptimizeRun);
    expect(settings).toContain('Load cases');
    expect(run).toContain('Optimize the whole car on the fixed load cases');
    expect(settings).not.toContain('Optimize the whole car on the fixed load cases');
    expect(run).not.toContain('Load cases');
    // The window (beside another tab): both.
    for (const t of ['Load cases', 'Optimize the whole car on the fixed load cases']) expect(html(OptimizeWindow)).toContain(t);
    // Round 38, step 3: a topic at a time.
    const whole = (['goals', 'cases', 'limits', 'search'] as const).map((t) => settingsAt('vehicle', t));
    expect(whole[0]).toContain('+ Add goal…');
    expect(whole[1]).toContain('Cornering (left turn)');
    expect(whole[2]).toContain('Ask before going past a limit');
    for (const t of ['Prefer small changes', 'edit in Whole car → Locks']) expect(whole[3]).toContain(t);
    expect(whole[0]).not.toContain('Cornering (left turn)');
    // The tests': its own two topics, then the whole car's.
    const loop = settingsAt('tests', 'loop');
    for (const t of ['Tests optimizer', 'Max widening', 'Use case', 'Time weight', 'title="Load cases"', 'title="Limits"']) expect(loop).toContain(t);
    openOptimizeSettings('tests', 'rates');
    expect(useOptimizeMenu.getState().topic.tests).toBe('rates');
    expect(settingsAt('tests', 'rates')).toContain('damper knees');
    const c = settingsAt('corner', 'goals') + settingsAt('corner', 'search');
    for (const t of ['+ Add goal…', 'Outside-wheel load in roll', 'edit in One corner → Locks']) expect(c).toContain(t);
    // Round 7 (I3): what may move (per design) is picked in the Locks tabs, not here; (I2) the tire grip model is the car's.
    for (const h of [...whole, loop, c]) for (const t of ['Free coordinates (', 'Pick coordinates', 'Length ranges (', '>Adjustments<', 'Tire grip model']) expect(h).not.toContain(t);
  });
  it("the Corner tab picks its own corner (the app's active one) without leaving the menu", () => {
    const h = html(OptimizeCornerPicker);
    for (const id of ['FL', 'FR', 'RL', 'RR']) expect(h).toContain(`>${id}</button>`);
    expect(h).toMatch(/aria-selected="true"[^>]*>FL</);
    // Left and right share a design by default: said so.
    if (useApp.getState().links.frontPair) expect(h).toContain('share one design');
  });
  it('each tab runs its optimizer: the run, its result and Apply / Undo are in the menu, not the sidebars', () => {
    for (const run of [CornerOptimizeRun, VehicleOptimizeRun]) {
      const h = html(run);
      expect(h).toContain('Run');
      for (const t of ['>Goals<', run === CornerOptimizeRun ? 'Optimize the FL + FR + RL + RR corner design' : '>Limits<']) expect(h).toContain(t);
      for (const s of ['Load cases', 'Free coordinates (', 'Limits (', 'Pick coordinates', 'Optimizer settings…']) expect(h).not.toContain(s);
    }
    expect(html(VehicleWhatMatters)).toContain('What matters most');
    // The Vehicle sidebar: Inputs and Locks only (the Corner sidebar likewise: Inspector, Inputs, Locks).
    const side = html(VehicleSidebar, { model: null });
    expect(side).toContain('Locks');
    expect(side).not.toContain('>Optimize<');
  });
  it('the tire grip model: its own topic of Whole car, linked from One corner → Tire', () => {
    shown(useApp, { vehicleTab: 'grip' });
    const side = html(VehicleSidebar, { model: null, corner: null });
    expect(side).toMatch(/<h2>Tire grip model<\/h2>[\s\S]*?<span class="topic-note">[\s\S]*?generic/);
    const tire = html(TirePanel);
    expect(tire).toContain('Whole car → Tire grip model</button>');
  });
  it('the free values: in the Locks tabs, under the locks and set apart from them (Locks stays blank with nothing locked)', () => {
    const c = html(CornerFreeValues);
    // Round 18, S1: every unlocked coordinate is free: no picking, a list with ranges and a lock each.
    for (const s of ['Free for the optimizer', 'Free coordinates (', 'Setup values', 'Length ranges (']) expect(c).toContain(s);
    expect(c).toMatch(/<summary>\d+ free/);
    expect(c).not.toContain('Pick coordinates');
    const v = html(VehicleFreeValues);
    for (const s of ['Free for the optimizer', 'Free coordinates (', 'Adjustments']) expect(v).toContain(s);
    // Not drawn as locks: no lock rows, its own frame.
    for (const h of [c, v]) { expect(h).not.toContain('lock-item'); expect(h).toContain('class="free-values"'); }
    // The locks themselves stay as they were: blank when nothing is locked.
    const locks = html(LocksPanel);
    expect(locks).toContain('Nothing is locked yet.');
    expect(locks).not.toContain('Free for the optimizer');
  });
});
