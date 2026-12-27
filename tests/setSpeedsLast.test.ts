// Round 18 (the user, 2026-12-19): grip only, a segment failing at the push takes its own set speeds only when they plan
// quicker than the small fixes (easing off where it went wrong, a slightly lower push). The user's car ran 1 cm off its
// line out of the offset gates on *Autocross (complex)* and *Between the gates* was held at its set 40 km/h (58 % of its
// grip, 1.79 s).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest } from '../src/core';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { importProject } from '../src/app/project';
import { segmentSpec, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

describe('grip only: the set speeds after the small fixes', () => {
  it("the user's car between the offset gates isn't held at its set speed", () => {
    const d = importProject(JSON.parse(readFileSync(new URL('./fixtures/betweenGates.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const t0 = (d as unknown as { tests: TestDesign[] }).tests[0]!;
    const t = t0;
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: t.onFail, speedLimits: true, ride: t.ride !== false, handling: t.ride !== false && t.handling !== false, driverSpeed: driverSpeedOf(t), ...planOption(t) });
    const i = t.segments.findIndex((s) => s.name === 'Between the gates');
    const s = r.segments[i]!;
    expect(s.capped).toBeFalsy();
    expect(s.plannedTime!).toBeLessThan(1.7);
    expect(s.maxUtilization).toBeGreaterThan(0.8);
    expect(r.ended).toBeFalsy();
    // (Held at its set speeds: 1.79 s, the test 36.84 s; then 1.55 s, 36.60 s. Round 33, D1: 37.35 s — the stop at the end
    // braked in time: sliding into it, no braking while the slide was caught, the car had crossed the end at 5.6 m/s.)
    expect(r.time!).toBeLessThan(37.5);
    expect(r.ride!.frames.at(-1)!.speed).toBeLessThan(1);
  }, slow(600000));
});
