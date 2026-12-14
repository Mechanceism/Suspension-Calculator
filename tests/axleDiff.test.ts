import { describe, expect, it } from 'vitest';
import { useApp, defaultDesign, axleSettings, oneDiffPerAxle, DEFAULT_SETTINGS, pickDesign } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';

// Round 12, N2: an axle has one differential (and a brake before it is the axle's): set on either side, both take it.
describe('one differential per axle (N2)', () => {
  it('a differential set on either corner sets its axle; other settings stay per corner', () => {
    let s = axleSettings(DEFAULT_SETTINGS, 'RR', 'diff', 'lsd');
    expect([s.RL.diff, s.RR.diff, s.FL.diff, s.FR.diff]).toEqual(['lsd', 'lsd', 'open', 'open']);
    s = axleSettings(s, 'FL', 'diff', 'locked');
    expect([s.FL.diff, s.FR.diff, s.RL.diff]).toEqual(['locked', 'locked', 'lsd']);
    // Per corner: ABS, an outboard / inboard brake.
    s = axleSettings(s, 'FR', 'abs', false);
    expect([s.FL.abs, s.FR.abs]).toEqual([true, false]);
    s = axleSettings(s, 'FR', 'brake', 'inboard');
    expect([s.FL.brake, s.FR.brake]).toEqual(['outboard', 'inboard']);
    // A brake before the differential: both take it, and leave it together.
    s = axleSettings(s, 'RR', 'brake', 'driveline');
    expect([s.RL.brake, s.RR.brake]).toEqual(['driveline', 'driveline']);
    s = axleSettings(s, 'RL', 'brake', 'outboard');
    expect([s.RL.brake, s.RR.brake]).toEqual(['outboard', 'outboard']);
  });

  it('the store sets both sides; a file with two differentials on an axle opens with its left one, noted', () => {
    useApp.getState().applyDesign(defaultDesign(), null, null);
    useApp.getState().setCornerSetting('FR', 'diff', 'locked');
    expect(useApp.getState().settings.FL.diff).toBe('locked');
    const d = pickDesign(useApp.getState());
    const file = serializeProject({ ...d, settings: { ...d.settings, RL: { ...d.settings.RL, diff: 'lsd' }, RR: { ...d.settings.RR, diff: 'open' } } }, 'x');
    const r = importProject(JSON.parse(JSON.stringify(file)));
    expect([r.design.settings.RL.diff, r.design.settings.RR.diff]).toEqual(['lsd', 'lsd']);
    expect(r.warnings.some((w) => /rear axle had a different differential on each side.*limited-slip/.test(w))).toBe(true);
    // Matching sides: nothing said.
    expect(importProject(JSON.parse(JSON.stringify(serializeProject(d, 'y')))).warnings.some((w) => /differential/.test(w))).toBe(false);
    expect(oneDiffPerAxle({ ...DEFAULT_SETTINGS, RR: { ...DEFAULT_SETTINGS.RR, brake: 'driveline' } }).RR.brake).toBe('outboard');
  });
});
