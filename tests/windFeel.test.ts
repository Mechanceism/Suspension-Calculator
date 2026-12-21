// Round 18, S13 (user): "wind should be accounted for by "feel" if aero on enabled" — the first drive knows no wind,
// a drive again plans with the wind it felt (along the course's direction at each point).
import { describe, expect, it } from 'vitest';
import { planSpeeds, type PlanCar } from '../src/core/tests/plan';
import { type SegmentSpec } from '../src/core/tests/segments';
import { runTest } from '../src/core';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem, windState } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, newSegment, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

const car: PlanCar = {
  muFront: 1, muRear: 1, frontShare: 0.5, cgHeight: 500, wheelbase: 2500, track: 1500, brakeBias: 0.65, driveSplit: 0,
  brakesFront: true, brakesRear: true, drivenFront: false, drivenRear: true, mass: 1000, dragArea: 0.5 * 1.2 * 0.8,
};
const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 100, v0: 30, v1: 30, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });
const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
const v = (x: number) => ({ text: String(x), value: x });

describe('round 18, S13: the wind by feel', () => {
  it('the planner drags on the speed through the air: a headwind slows a run that coasts, a tailwind speeds it', () => {
    // Coasting from 40 m/s: only the drag slows the car (no brakes asked, set speeds the most).
    const segs = [seg({ distance: 300, v0: 40, v1: 20 })];
    const t = (hw: number) => planSpeeds(segs, car, [0.95], [], hw ? { headwind: () => hw } : {}).time;
    expect(t(8)).toBeGreaterThanOrEqual(t(0) - 1e-9);
    expect(t(-8)).toBeLessThanOrEqual(t(0) + 1e-9);
    expect(planSpeeds(segs, car, [0.95], [], { headwind: () => 0 }).time).toBeCloseTo(t(0), 9);
  });

  it('aero on: a run into a headwind plans slower than in still air once the driver has felt it', () => {
    const planned = (wind?: [number, number, number]) => {
      const st0 = { ...defaultDesign(), aero: { ...defaultDesign().aero, on: true } } as unknown as AppState;
      const p = buildVehicleProblem(wind ? windState(st0, wind) : st0).problem;
      const t: TestDesign = {
        ...TEST_PRESETS[0]!.make(), id: 'w',
        segments: [newSegment({ name: 'Run', distance: v(400), speedStart: v(10), speedEnd: v(60) })],
      };
      const r = runTest(p, geoms(p) as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
      expect(r.ended).toBeFalsy();
      return { planned: r.plannedTime ?? NaN, time: r.time ?? NaN };
    };
    const still = planned(), head = planned([-10, 0, 0]), tail = planned([10, 0, 0]);
    // The course heads along +x: wind toward −x meets the car.
    expect(head.planned).toBeGreaterThan(still.planned + 0.5);
    // And it's driven that way too; with a tailwind quicker. (A tailwind's plan is quicker too, until the ladder
    // eases off where its higher speeds fail: measured 10.85 s planned on the re-drive, 11.56 s after the ladder.)
    expect(head.time).toBeGreaterThan(still.time + 0.5);
    expect(tail.time).toBeLessThan(still.time);
  }, slow(300000));
});
