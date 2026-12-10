import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useOptimizeMenu, openOptimizeSettings } from '../src/app/optimizeMenuStore';
import { OptimizePanel, VehicleOptimizePanel, CornerOptimizeSettings, VehicleOptimizeSettings } from '../src/app/panels/OptimizePanel';
import { TestsOptimizerSettings } from '../src/app/panels/TestsPanels';
import { OptimizeMenu, OptimizeCornerPicker } from '../src/app/panels/OptimizeMenu';
import { useApp } from '../src/app/store';

// Round 6 (H3): the optimizer settings in one place — the Optimize menu (top bar) — the pages keep their run buttons.
const html = (c: Parameters<typeof createElement>[0], props: object = {}) => renderToStaticMarkup(createElement(c, props));

describe('the Optimize menu', () => {
  it('a page\'s "Optimizer settings…" opens it at that optimizer\'s tab', () => {
    expect(useOptimizeMenu.getState().open).toBe(false);
    openOptimizeSettings('corner');
    expect(useOptimizeMenu.getState()).toEqual({ open: true, tab: 'corner' });
    openOptimizeSettings('vehicle');
    expect(useOptimizeMenu.getState()).toEqual({ open: true, tab: 'vehicle' });
    useOptimizeMenu.setState({ open: false });
    // (Rendered on the server a store shows its first state — the menu shut: its button only.)
    expect(html(OptimizeMenu)).toContain('>Optimize</button>');
    // Its tabs: the whole car's settings with the Tests optimizer's own, and the corner's.
    const m = html(VehicleOptimizeSettings, { extra: createElement(TestsOptimizerSettings) });
    for (const s of ['Load cases', 'Goals', 'Free coordinates', 'Adjustments', 'Limits', 'Tests optimizer', 'Max widening', 'Use case', 'Time weight', 'Tire grip model']) expect(m).toContain(s);
    const c = html(CornerOptimizeSettings);
    for (const s of ['Goals', 'Free coordinates', 'Length ranges', 'Tire grip model']) expect(c).toContain(s);
  });
  it("the Corner tab picks its own corner (the app's active one) without leaving the menu", () => {
    const h = html(OptimizeCornerPicker);
    for (const id of ['FL', 'FR', 'RL', 'RR']) expect(h).toContain(`>${id}</button>`);
    expect(h).toMatch(/aria-selected="true"[^>]*>FL</);
    // Left and right share a design by default: said so.
    if (useApp.getState().links.frontPair) expect(h).toContain('share one design');
  });
  it('the pages: a summary, the way to the settings and the run — not the settings themselves', () => {
    for (const page of [OptimizePanel, VehicleOptimizePanel]) {
      const h = html(page);
      expect(h).toContain('Optimizer settings…');
      expect(h).toContain('Run');
      for (const s of ['Load cases', 'Free coordinates (', 'Limits (', 'Pick coordinates']) expect(h).not.toContain(s);
    }
  });
});
