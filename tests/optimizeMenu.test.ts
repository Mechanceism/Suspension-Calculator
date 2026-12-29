import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useOptimizeMenu, openOptimizeSettings, toggleOptimizeMenu } from '../src/app/optimizeMenuStore';
import { CornerOptimizeRun, VehicleOptimizeRun, VehicleWhatMatters, CornerOptimizeSettings, VehicleOptimizeSettings, CornerFreeValues, VehicleFreeValues } from '../src/app/panels/OptimizePanel';
import { VehicleSidebar } from '../src/app/panels/VehiclePanels';
import { TirePanel } from '../src/app/panels/TirePanel';
import { LocksPanel } from '../src/app/panels/LocksPanel';
import { TIRE_GRIP_SECTION } from '../src/app/panels/TireGripPanel';
import { TestsOptimizerSettings } from '../src/app/panels/TestsPanels';
import { OptimizeButton, OptimizeWindow, OptimizeCornerPicker } from '../src/app/panels/OptimizeMenu';
import { useApp } from '../src/app/store';
import { closeWindow, useWindows, winShown } from '../src/app/windows/windowStore';

// Round 6 (H3), round 7: the optimizers in one place — the Optimize menu (top bar): run first, then the settings.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const html = (c: (p: any) => ReturnType<typeof createElement> | null, props: object = {}) => renderToStaticMarkup(createElement(c, props));

/** The window open or not, and its tab. */
const menu = () => ({ open: winShown(useWindows.getState(), 'optimize'), tab: useOptimizeMenu.getState().tab });

describe('the Optimize window', () => {
  it('a page\'s "Optimizer settings…" opens it at that optimizer\'s tab', () => {
    expect(menu().open).toBe(false);
    openOptimizeSettings('corner');
    expect(menu()).toEqual({ open: true, tab: 'corner' });
    openOptimizeSettings('vehicle');
    expect(menu()).toEqual({ open: true, tab: 'vehicle' });
    closeWindow('optimize');
    expect(html(OptimizeButton)).toContain('>Optimize</button>');
    expect(html(OptimizeWindow)).toContain('Whole car (Vehicle + Tests)');
    // Its tabs: the whole car's settings with the Tests optimizer's own, and the corner's.
    const m = html(VehicleOptimizeSettings, { extra: createElement(TestsOptimizerSettings) });
    for (const s of ['Load cases', 'Goals', 'Limits', 'Tests optimizer', 'Max widening', 'Use case', 'Time weight', 'edit in Vehicle → Locks']) expect(m).toContain(s);
    const c = html(CornerOptimizeSettings);
    for (const s of ['Goals', 'Search', 'edit in Corner → Locks']) expect(c).toContain(s);
    // Round 7 (I3): what may move (per design) is picked in the Locks tabs, not here.
    for (const h of [m, c]) for (const s of ['Free coordinates (', 'Pick coordinates', 'Length ranges (', '>Adjustments<']) expect(h).not.toContain(s);
    // Round 7 (I2): the tire grip model is the car's, not the optimizer's — in neither tab.
    for (const h of [m, c]) expect(h).not.toContain('Tire grip model');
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
      expect(h).toContain('Goals:');
      for (const s of ['Load cases', 'Free coordinates (', 'Limits (', 'Pick coordinates', 'Optimizer settings…']) expect(h).not.toContain(s);
    }
    expect(html(VehicleWhatMatters)).toContain('What matters most');
    // The Vehicle sidebar: Inputs and Locks only (the Corner sidebar likewise: Inspector, Inputs, Locks).
    const side = html(VehicleSidebar, { model: null });
    expect(side).toContain('>Locks');
    expect(side).not.toContain('>Optimize<');
  });
  it("its button opens it at the page's tab, and keeps a tab picked by hand until the page changes", () => {
    closeWindow('optimize');
    useOptimizeMenu.setState({ tab: 'vehicle', from: undefined });
    toggleOptimizeMenu('corner');
    expect(menu()).toMatchObject({ open: true, tab: 'corner' });
    useOptimizeMenu.setState({ tab: 'vehicle' }); // picked by hand
    toggleOptimizeMenu('corner');
    expect(menu().open).toBe(false);
    toggleOptimizeMenu('corner');
    expect(menu()).toMatchObject({ open: true, tab: 'vehicle' });
    toggleOptimizeMenu('corner');
    for (const [w, tab] of [['vehicle', 'vehicle'], ['tests', 'vehicle'], ['corner', 'corner']] as const) {
      toggleOptimizeMenu(w);
      expect(menu()).toMatchObject({ open: true, tab });
      toggleOptimizeMenu(w);
    }
  });
  it('the tire grip model: its own section in Vehicle → Inputs, linked from Corner → Inputs → Tire', () => {
    const side = html(VehicleSidebar, { model: null });
    expect(side).toContain(`id="${TIRE_GRIP_SECTION}"`);
    expect(side).toMatch(/<summary><span>Tire grip model<\/span><span[^>]*>generic<\/span>/);
    const tire = html(TirePanel);
    expect(tire).toContain('Vehicle → Inputs → Tire grip model</button>');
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
