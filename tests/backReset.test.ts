/**
 * Round 13, O2b: a segment still failing after its own ladder and after slowing the ones before it (N7) gets a second
 * pass — starting its own ladder over each time the one before it is slowed, instead of staying at its lowest push
 * (planned that slowly the driver brakes hard as the car comes in sliding, which makes it worse). Found when a wider
 * track (O2) let the FSAE car spin on Autocross (complex): it now finishes.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest } from '../src/core';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { slow } from './slow';

describe('slowing down before a failing segment, a second pass (O2b)', () => {
  it('the FSAE car on Autocross (complex) with the SCCA course: finishes, the spin cured', () => {
    // The FSAE car profile and the preset with its course type (SCCA autocross, 4.6 m) ticked.
    const d = importProject(JSON.parse(readFileSync(new URL('./fixtures/fsaeAutocrossCourse.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
    const t = { ...(d.tests[0]! as TestDesign), centerLine: true }; // (The case as found, on the road's center: round 13, O4's planned line drives it otherwise.)
    expect(t.course).toMatchObject({ on: true, kind: 'sccaAutocross' });
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t), plan: { ...planOption(t).plan!, o11: false }, catchSlides: false, lineEase: false }); // (O6, O11, round 34's L7: the driver and the ladder as the case was found — with O11 segment 12 keeps the push, its turn at 94 % speed, 40.89 s)
    // Before O2b: spun in segment 12 at 18.3 s (did not finish), every segment left at 95 %.
    expect(r.segments.flatMap((s) => s.findings).some((f) => f.check === 'offCourse')).toBe(false);
    expect(r.passed).toBe(true);
    expect(r.segments[12]!.passed).toBe(true);
    // Slowed in the gate before it.
    expect(r.segments[11]!.gripTarget!).toBeLessThan(0.9);
    expect(r.time!).toBeGreaterThan(38);
    expect(r.time!).toBeLessThan(45);
  }, slow(300000));
});
