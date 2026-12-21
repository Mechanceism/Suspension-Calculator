import { describe, expect, it } from 'vitest';
import { planSpeeds, type PlanCar } from '../src/core/tests/plan';
import { G, type SegmentSpec } from '../src/core/tests/segments';
import { runTest, DEFAULT_STYLE_VALUES } from '../src/core';
import { gripAtTemperature } from '../src/core/tire/thermal';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, newSegment, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

const car: PlanCar = {
  muFront: 1, muRear: 1, frontShare: 0.5, cgHeight: 500, wheelbase: 2500, track: 1500, brakeBias: 0.65, driveSplit: 0,
  brakesFront: true, brakesRear: true, drivenFront: false, drivenRear: true, mass: 1000,
};
const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 100, v0: 30, v1: 30, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });
const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
const v = (x: number) => ({ text: String(x), value: x });
const MPH = 0.44704;

describe('round 18, S12: the tires’ grip by feel', () => {
  it('the planner takes a turn at the grip the tires have (the grip it feels)', () => {
    const segs = [seg({ distance: 150 }), seg({ distance: 40, path: 'left', radius: 25 }), seg({ distance: 100 })];
    const full = planSpeeds(segs, car, [0.95, 0.95, 0.95]);
    const cold = planSpeeds(segs, car, [0.95, 0.95, 0.95], [], { gripFeel: [1, 0.6, 1] });
    // In the turn: the cornering speed at 95 % of the grip it has (60 %).
    const vCold = Math.sqrt(0.95 * 0.6 * G * 25);
    for (const x of cold.plans[1]!.v) expect(x).toBeLessThanOrEqual(vCold + 1e-6);
    expect(Math.min(...full.plans[1]!.v)).toBeGreaterThan(vCold * 1.2);
    expect(cold.time).toBeGreaterThan(full.time);
    // A feel of 1 (or none) plans as before.
    expect(planSpeeds(segs, car, [0.95, 0.95, 0.95], [], { gripFeel: [1, 1, 1] }).time).toBeCloseTo(full.time, 9);
  });

  it('cold slicks are driven gently and finish; a line-lock burnout is no slower', () => {
    expect(gripAtTemperature('slick', 20)).toBeLessThan(0.65);
    const p = buildVehicleProblem({ ...defaultDesign(), tireCompound: { front: 'slick', rear: 'slick' } } as unknown as AppState).problem;
    const time = (lineLock: number) => {
      const t: TestDesign = {
        ...TEST_PRESETS[0]!.make(), id: 'b', style: 'drag', weather: { air: 15, track: 20 }, styleValues: { ...DEFAULT_STYLE_VALUES, lineLock },
        segments: [
          newSegment({ name: 'Launch', distance: v(60), speedStart: v(0), speedEnd: v(40 * MPH) }),
          newSegment({ name: 'Turn', path: 'left', radius: v(30), distance: v(40), speedStart: v(40 * MPH), speedEnd: v(40 * MPH) }),
          newSegment({ name: 'Out', distance: v(60), speedStart: v(40 * MPH), speedEnd: v(50 * MPH) }),
        ],
      };
      const r = runTest(p, geoms(p) as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
      expect(r.ended).toBeFalsy();
      return r.time ?? NaN;
    };
    const none = time(0), burn = time(3);
    expect(Number.isFinite(none)).toBe(true);
    expect(burn).toBeLessThanOrEqual(none + 0.02);
  }, slow(300000));
});
