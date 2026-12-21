/**
 * Round 17, R12a: a segment failing over a crest (a wheel topping out or bottoming, or too few wheels down) climbs the
 * crest's rungs first: the crest taken keeping more of the tires' load (CREST_KEEPS; 0.3 before), the push kept.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { planSpeeds, crestSpeed, type PlanCar } from '../src/core/tests/plan';
import { G, type SegmentSpec } from '../src/core/tests/segments';
import { CREST_KEEPS, planStartOf } from '../src/core/tests/run';
import { runTest } from '../src/core';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { slow } from './slow';

const car: PlanCar = {
  muFront: 1, muRear: 1, frontShare: 0.5, cgHeight: 500, wheelbase: 2500, track: 1500, brakeBias: 0.65, driveSplit: 0,
  brakesFront: true, brakesRear: true, drivenFront: false, drivenRear: true, mass: 1000,
};
const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 40, v0: 30, v1: 30, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });

describe('R12a: the crest taken keeping more of the load', () => {
  it('the rungs, and the planner over a transition', () => {
    expect(CREST_KEEPS[0]!).toBeGreaterThan(0.3);
    for (let k = 1; k < CREST_KEEPS.length; k++) expect(CREST_KEEPS[k]!).toBeGreaterThan(CREST_KEEPS[k - 1]!);
    expect(crestSpeed(-0.02, 0, 0.6) / crestSpeed(-0.02)).toBeCloseTo(Math.sqrt(0.4 / 0.7), 9);
    expect(crestSpeed(0.02, 0, 0.6)).toBe(Infinity);
    // +8 % to −8 % over 8 m: a crest of curvature −0.02 /m (radius 50 m).
    const segs = [seg({ grade: 0.08 }), seg({ distance: 8, grade: 0.08, gradeEnd: -0.08 }), seg({ grade: -0.08 })];
    const vOver = (keep?: number[]) => Math.min(...planSpeeds(segs, car, [0.95, 0.95, 0.95], [], { gripOnly: {}, wheelsDown: [true, true, true], ...(keep ? { crestKeep: keep } : {}) }).plans[1]!.v);
    const v30 = vOver(), v60 = vOver([0.3, 0.6, 0.3]);
    expect(v30).toBeLessThan(Math.sqrt((0.7 * G) / 0.02) + 0.05);
    expect(v60 / v30).toBeCloseTo(Math.sqrt(0.4 / 0.7), 1);
  });

  it('the user’s car over the Rally stage’s crest: it topped out at 0.3 of the load; on a crest rung it passes, the push kept', () => {
    const d = importProject(JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
    const t0 = { ...TEST_PRESETS.find((x) => x.label.startsWith('Rally'))!.make(), id: 't' } as TestDesign;
    // Up to the crest, the crest, over it and down (smooth: the stage's rough patches left out).
    const t: TestDesign = { ...t0, segments: t0.segments.slice(2, 6).map((s) => ({ ...s, rough: s.rough ? { ...s.rough, on: false } : s.rough })) };
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
    const over = r.segments[2]!;
    expect(over.crestKeep).toBeGreaterThanOrEqual(CREST_KEEPS[0]!);
    expect(over.gripTarget).toBeCloseTo(0.95, 6);
    expect(over.findings.some((f) => f.severity === 'fail' && (f.check === 'bottoming' || f.check === 'airborne'))).toBe(false);
    // Kept for a run started from this one's choices.
    expect(planStartOf(r)![2]!.crest).toBe(CREST_KEEPS.indexOf(over.crestKeep!) + 1);
  }, slow(600000));
});
