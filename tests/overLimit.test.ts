import { describe, expect, it } from 'vitest';
import { lostAcceleration, spellBook } from '../src/core/tests/ride';
import { driverNumbers } from './driverNumbers';
import { PROFILES } from '../src/core/tests/checks';
import { runTest } from '../src/core';
import type { AppState } from '../src/app/store';
import { defaultDesign } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, planOption } from '../src/app/tests';
import type { VehicleResult } from '../src/core/vehicle/vehicle';
import { slow } from './slow';
import { withGenericTires } from './genericTires';

const { LOST_SPEED_FAIL } = driverNumbers;

// Round 4 (F10): over the limit is judged by what it costs — a moment past the grip (a squeal) is noted; it fails
// only when it loses speed in the direction the car is trying to go, or the car runs off the line.
describe('over the limit: judged by what it costs', () => {
  const corner = (fx: number, fy: number, shortfall: number) => ({ longitudinalForce: fx, lateralForce: fy, shortfall });
  const resultOf = (c: Record<string, ReturnType<typeof corner>>) => ({
    corners: Object.fromEntries(Object.entries(c).map(([id, x]) => [id, { longitudinalForce: x.longitudinalForce, lateralForce: x.lateralForce }])),
    grip: { corners: Object.fromEntries(Object.entries(c).map(([id, x]) => [id, { shortfall: x.shortfall }])) },
  }) as unknown as VehicleResult;

  it('only the longitudinal part of what the tires can’t deliver costs speed', () => {
    const ok = corner(0, 0, 0);
    // A front tire sliding sideways at turn-in (no drive or braking): no speed lost.
    expect(lostAcceleration(resultOf({ FL: corner(0, 3000, 300), FR: ok, RL: ok, RR: ok }), 1000)).toBe(0);
    // Wheelspin: 200 N of a purely longitudinal 2000 N can't be delivered → 0.2 m/s².
    expect(lostAcceleration(resultOf({ FL: ok, FR: ok, RL: corner(2000, 0, 200), RR: ok }), 1000)).toBeCloseTo(0.2, 9);
    // Braking in a turn (3-4-5): the shortfall's longitudinal share, 3/5.
    expect(lostAcceleration(resultOf({ FL: corner(-3000, 4000, 500), FR: ok, RL: ok, RR: ok }), 1000)).toBeCloseTo(0.3, 9);
    expect(LOST_SPEED_FAIL * 3.6).toBeCloseTo(1, 9);
    // A slide is a Warning; running off the line still fails.
    expect(PROFILES.default.checks.spin.severity).toBe('warn');
    expect(PROFILES.default.checks.pathError.severity).toBe('fail');
  });

  it('a brief overload is noted (a Warning), one that costs speed fails', () => {
    const under = { check: 'understeer' as const, severity: 'fail' as const, text: 'Understeer: FL, FR past their grip' };
    const judge = (lostAcc: number, steps: number) => {
      const book = spellBook(true, 0.1);
      for (let k = 0; k < 40; k++) book.see(k >= 10 && k < 10 + steps ? [under] : [], k * 0.02, k >= 10 && k < 10 + steps ? lostAcc : 0, 0.02);
      return book.report();
    };
    // 0.2 s at 0.3 m/s² lost: 0.06 m/s, under the 1 km/h that fails.
    const brief = judge(0.3, 10);
    expect(brief.length).toBe(1);
    expect(brief[0]!.severity).toBe('warn');
    expect(brief[0]!.text).toBe('Understeer: FL, FR past their grip (at 0.2 s): brief, costs ≈ 0.2 km/h of speed (like a tire squeal: noted)');
    // 0.5 s at 1 m/s²: 0.5 m/s (1.8 km/h) lost, a Fail.
    const costly = judge(1, 25);
    expect(costly[0]!.severity).toBe('fail');
    expect(costly[0]!.text).toMatch(/costs ≈ 1\.8 km\/h of speed$/);
    // Shorter than the grip time (0.1 s): not counted at all.
    expect(judge(5, 4)).toEqual([]);
  });

  it('the default car on Autocross (simple), grip only: passes, the driver keeps the full push', () => {
    // (Round 47, B11: on its generic tires and a rigid frame, as set up; on its own parts see below.)
    const p = buildVehicleProblem(withGenericTires('fsae', true) as unknown as AppState).problem;
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
    const t0 = TEST_PRESETS.find((x) => x.label.startsWith('Autocross (simple)'))!.make();
    // A 250 % lane: this car leaves the default 200 % one by 1 cm at the hairpin exit (the lane isn't what's tested here).
    const t = { ...t0, id: 'x', checks: { ...t0.checks, pathError: { ...t0.checks.pathError, threshold: 250 } } };
    const specs = t.segments.map((s) => segmentSpec(s, t));
    // As the app drives it (the pedal driver with planned speeds). (M3f2: on the old road-frame model this run had a brief
    // overload at turn-in, noted; the world car has none, only grip use over 90 %. The rule is checked above.)
    const run = runTest(p, geoms, specs, { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: true, ...planOption(t) });
    const capped = runTest(p, geoms, specs, { onFail: 'report', speedLimits: true, ride: true, handling: true, ...planOption({ ...t, speedMode: 'max' }) });
    expect(run.passed).toBe(true);
    const over = run.segments.flatMap((s) => s.findings).filter((f) => ['understeer', 'oversteer', 'wheelspin', 'lockup'].includes(f.check));
    for (const f of over) { expect(f.severity).toBe('warn'); expect(f.text).toMatch(/noted/); }
    // (Round 13, O7: a segment eased because the run was quicker so as driven notes its lower push; none other.)
    // (Round 18: the hairpin's exit is lowered by the ladder itself — no longer held at its set speeds first and then
    // eased by O7 — to the same 80.7 % and 13.40 s; the others keep the full push.)
    // (Round 34, L7: easing off by how far wide it runs, it isn't quicker on a lower push there either: the full push throughout.)
    expect(run.segments.some((s) => s.drivenQuicker)).toBe(false);
    expect(run.segments.slice(0, -1).filter((s) => !s.drivenQuicker).flatMap((s) => s.findings).some((f) => f.check === 'gripTarget')).toBe(false);
    expect(run.time!).toBeLessThan(capped.time! - 0.3);
    // The default car on its own tires and frame twist: passes too, quicker, with the hairpin (segment 2) lowered to 80 % of the grip by the ladder.
    const q = buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
    const own = runTest(q, Object.fromEntries(Object.entries(q.designs).map(([r, d]) => [r, d!.geometry])), specs, { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: true, ...planOption(t) });
    expect(own.passed).toBe(true);
    expect(own.time!).toBeLessThan(run.time!);
    expect(own.segments.map((s, i) => s.findings.some((f) => f.check === 'gripTarget') ? i : -1).filter((i) => i >= 0 && i < own.segments.length - 1)).toEqual([2]);
  }, slow(240000));
});
