// Round 18, S5 (user): damper click numbers are "way too specific… they just need values to look for or to set to" —
// the dampers as a dyno sheet reads them: force at the shock at standard shaft speeds, bump and rebound.
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DYNO_SPEEDS, damperSheet } from '../src/core/vehicle/vehicle';
import { DamperSheet, AllDamperSheets, shaftSpeedOf, sheetText } from '../src/app/panels/DamperSheet';
import { useApp, baseDesign, defaultDesign } from '../src/app/store';
import { useUnits, PRESETS } from '../src/app/units';

describe('the damper sheet (S5)', () => {
  afterEach(() => useUnits.getState().setSystem('metric'));

  it('force at the shock at 0.05, 0.1, 0.25, 0.5 m/s: linear, two-stage and dyno curves', () => {
    expect([...DYNO_SPEEDS]).toEqual([0.05, 0.1, 0.25, 0.5]);
    const lin = damperSheet({ bump: 1500, rebound: 2500 });
    expect(lin.map((r) => [r.bump, r.rebound])).toEqual([[75, 125], [150, 250], [375, 625], [750, 1250]]);
    // Two-stage: the low-speed rate up to the knee (0.1 m/s), the high-speed rate past it.
    const two = damperSheet({ bump: 1500, rebound: 2500, bumpHigh: 750, reboundHigh: 1250, bumpKnee: 0.1, reboundKnee: 0.1 });
    expect(two[1]).toEqual({ v: 0.1, bump: 150, rebound: 250 });
    expect(two[3]!.bump).toBeCloseTo(150 + 750 * 0.4, 9);
    expect(two[3]!.rebound).toBeCloseTo(250 + 1250 * 0.4, 9);
    // A dyno curve: read off it (linear between its points).
    const curve = damperSheet({ bump: 0, rebound: 0, curve: { bump: [[0.1, 200], [0.5, 600]], rebound: [[0.1, 400], [0.5, 1000]] } });
    expect(curve[0]).toEqual({ v: 0.05, bump: 100, rebound: 200 });
    expect(curve[2]!.bump).toBeCloseTo(350, 9);
    expect(curve[2]!.rebound).toBeCloseTo(625, 9);
  });

  it('shown for the corner’s damper, and every design’s in the Tests; in/s and lbf in imperial', () => {
    useApp.getState().applyDesign(baseDesign(), 'Mine', null);
    const spec = { bump: 1500, rebound: 2500 };
    let html = renderToStaticMarkup(createElement(DamperSheet, { spec }));
    expect(html).toContain('0.05 m/s');
    expect(html).toContain('75 N');
    expect(html).toContain('1250 N');
    // Imperial (the display units' function: server rendering reads the store's first state).
    const imp = shaftSpeedOf(PRESETS.imperial);
    expect(DYNO_SPEEDS.map((v) => imp.show(v))).toEqual(['2.0', '3.9', '9.8', '19.7']);
    expect(imp.unit).toBe('in/s');
    expect(imp.force(4.4482216153 * 100)).toBe('100 lbf');
    const text = sheetText([{ label: 'FL', spec }], imp);
    expect(text.split('\n')[0]).toBe('Shaft speed (in/s)\tFL bump (lbf)\tFL rebound (lbf)');
    expect(text.split('\n')[4]).toBe('19.7\t169\t281');
    const all = renderToStaticMarkup(createElement(AllDamperSheets));
    expect(all).toMatch(/Dampers at the shock/);
    // A column for each design (named by its corners), bump / rebound in each cell.
    expect(all).toMatch(/<th>FL[^<]*<\/th>/);
    // (Server rendering reads the store's first state: the default car, round 47's FSAE car, its front and rear dampers.)
    for (const c of ['FL', 'RL'] as const) {
      const dm = defaultDesign().corners[c].damper;
      expect(all).toContain(`${Math.round(0.05 * dm.bumpDamping.value)} / ${Math.round(0.05 * dm.reboundDamping.value)}`);
    }
  });
});
