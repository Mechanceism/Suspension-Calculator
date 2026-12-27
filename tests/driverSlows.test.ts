import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runTest, PROFILES, CHECK_IDS, CHECK_META, slowsFor, type CheckProfile, type Finding } from '../src/core';
import { defaultDesign, useApp, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';
import { serializeProject, importProject } from '../src/app/project';
import { ChecksTable } from '../src/app/panels/TestsPanels';
import { slow } from './slow';

// Round 11 (the user, 2026-12-13): with speeds as maximums the driver slowed down (or took a segment another way) for
// the driving Fails, and on the Rally stage that hid every break: the parts broke only at the full push. Now each rule
// says whether the driver slows down for it (its Slows tick), and a break or the driver hurt keeps the speed — found, not
// avoided — unless the user ticks it, or the run ends in that segment.
const DEFAULT_SLOWS = ['understeer', 'oversteer', 'pathError', 'spin', 'offCourse', 'airborne', 'wheelLift', 'rollover', 'trailerSway', 'nearLimit', 'lockup', 'wheelspin', 'steerLimit', 'speedNotReached', 'endSpeed', 'bottoming']; // (endSpeed: round 33, D2) // (bottoming: since round 13, the user 2026-12-16)

const rally = (edit: (c: CheckProfile) => CheckProfile = (c) => c) => {
  const p = buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
  const t0 = { ...TEST_PRESETS.find((x) => x.label.startsWith('Rally'))!.make(), id: 't' } as TestDesign;
  const t = { ...t0, checks: edit(t0.checks), centerLine: true }; // (The case as found, on the road's center: round 13, O4's planned line drives it otherwise.)
  const specs = t.segments.map((s) => segmentSpec(s, t));
  return runTest(p, geoms as never, specs, { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
};
const broke = (fs: Finding[]) => fs.filter((f) => f.check === 'partOverload' && f.severity === 'fail');

describe('what the driver slows down for (round 11)', () => {
  it('by default the driving Fails; a break and the driver hurt hold the speed; the driver\'s own note has no tick', () => {
    const c = PROFILES.default.checks;
    expect(CHECK_IDS.filter((id) => slowsFor(c, id)).sort()).toEqual([...DEFAULT_SLOWS].sort());
    // (Round 23: a part under its own safety factor holds the speed too, as one overloaded.)
    expect(CHECK_IDS.filter((id) => CHECK_META[id].holds).sort()).toEqual(['driverInjury', 'frameGive', 'partMargin', 'partOverload']);
    for (const id of ['gripTarget', 'noSolution', 'beyondGrip'] as const) {
      expect(CHECK_META[id].noSlow).toBe(true);
      expect(slowsFor({ ...c, [id]: { ...c[id], slows: true } }, id)).toBe(false);
    }
    expect(slowsFor({ ...c, partOverload: { ...c.partOverload!, slows: true } }, 'partOverload')).toBe(true);
    expect(slowsFor({ ...c, airborne: { ...c.airborne, slows: false } }, 'airborne')).toBe(false);
  });

  it('the Rally stage at full push breaks parts in segments 8 and 10: the driver keeps that speed and every break is reported', () => {
    const r = rally();
    const segs = r.segments.map((s) => broke(s.findings).length);
    // (Segments 8–10 until round 13, O5b: with no top speed in grip only the straight between them, segment 9, ends at
    // its own set speeds and nothing breaks there.)
    for (const i of [7, 9]) {
      expect(segs[i]).toBeGreaterThan(0);
      const s = r.segments[i]!;
      expect(s.gripTarget).toBeCloseTo(0.95, 9);
      // It fails what the driver would slow down for too, and says why it didn't.
      expect(s.findings.some((f) => f.severity === 'fail' && DEFAULT_SLOWS.includes(f.check))).toBe(true);
      expect(s.findings.find((f) => f.check === 'gripTarget')!.text).toMatch(/^The driver kept the speed here \(pushing to 95 % of the grip\): Part overloaded failed, and the driver doesn't slow down to avoid that \(its Slows tick\), so it fails [A-Za-z ,/]+ too$/);
    }
    expect(r.ended).toBeUndefined();
    // Ticked to slow down for breaks too, the driver slows those segments and nothing breaks (as before).
    const slows = rally((c) => ({ ...c, partOverload: { ...c.partOverload!, slows: true } }));
    expect(slows.segments.flatMap((s) => broke(s.findings))).toEqual([]);
    // Segment 8 taken slower (a lower push, or since O5b its own set speeds).
    expect(Math.max(...slows.segments[7]!.plan!.v)).toBeLessThan(Math.max(...r.segments[7]!.plan!.v) - 0.5);
    expect(slows.segments.every((s) => !/kept the speed/.test(s.findings.find((f) => f.check === 'gripTarget')?.text ?? ''))).toBe(true);
  }, slow(470000)); // (Raised 230 s, the user 2026-12-25: it ran out of time twice while the suite shared a 2-core laptop with Fusion.)

  it('the Slows column in the rules table, saved with the project only where it differs from the default', () => {
    const c = PROFILES.default.checks;
    const html = renderToStaticMarkup(createElement(ChecksTable, { checks: c, onChange: () => {} }));
    expect(html).toContain('>Slows</th>');
    const box = (label: string) => html.match(new RegExp(`<input[^>]*aria-label="The driver slows down for ${label}"[^>]*>`))?.[0] ?? '';
    expect(box('Wheels on the ground')).toContain('checked=""');
    expect(box('Part overloaded')).not.toBe('');
    expect(box('Part overloaded')).not.toContain('checked=""');
    expect(html).not.toContain('The driver slows down for Driver push lowered');
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Pothole'))!.make(), id: 't' } as TestDesign;
    const ticked = { ...t, checks: { ...t.checks, partOverload: { ...t.checks.partOverload!, slows: true }, airborne: { ...t.checks.airborne, slows: false }, gripTarget: { ...t.checks.gripTarget!, slows: true } } };
    const back = importProject(JSON.parse(JSON.stringify(serializeProject({ ...useApp.getState(), tests: [ticked] } as never, 'x'))));
    expect(back.warnings).toEqual([]);
    const k = back.design.tests[0]!.checks;
    expect(k.partOverload!.slows).toBe(true);
    expect(k.airborne.slows).toBe(false);
    expect(k.gripTarget!.slows).toBeUndefined();
    expect(k.wheelspin.slows).toBeUndefined();
  });
});
