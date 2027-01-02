/**
 * Round 21, V1 + V2: the steering's forces in the drive. The driver turns the steering wheel against the tires' torque on
 * it (and the friction) with their strength, less the faster the hands move, with power steering's help; winding in
 * against the tires is slower than unwinding with them; a driver who can't hold the wheel is pushed back.
 */
import { describe, expect, it } from 'vitest';
import { runTest } from '../src/core';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { steerLimit, driverShare, assistMax, tireSteerTorque, DEFAULT_STEER_SYSTEM as S } from '../src/core/tests/steerTorque';
import { steerTable } from '../src/core/tests/handling';
import { assembleVehicle } from '../src/core/optimize/vehicle';
import { steeringEffort } from '../src/core/suspension/steeringEffort';
import { slow } from './slow';

const DEG = Math.PI / 180;

describe('round 21: the driver against the steering', () => {
  it('winding in against the tires is slower than unwinding with them; at no load the hands\u2019 speed', () => {
    const free = steerLimit(S, 0, 10);
    expect(free.up).toBeGreaterThan(0.9 * S.handSpeed);
    expect(free.down).toBeCloseTo(free.up, 6);
    // The tires push the wheel toward − rack (back to center from a + turn) with 20 N·m.
    const l = steerLimit(S, -20, 10);
    expect(l.up).toBeLessThan(l.down);
    // Against 20 N·m + 1 friction with 40 of strength: T (1 − ω/ω_max) = 21 → ω = 0.475 ω_max.
    expect(l.up / S.handSpeed).toBeCloseTo(1 - 21 / 40, 3);
    expect(l.hold).toBeCloseTo(19, 6);
    expect(l.share).toBeCloseTo(19 / 40, 6);
    expect(l.pushed).toBe(0);
  });
  it('a driver who can\u2019t hold the wheel is pushed back the tires\u2019 way', () => {
    const l = steerLimit(S, -60, 10);
    expect(l.pushed).toBe(-1);
    expect(l.back).toBeGreaterThan(0);
    expect(l.up).toBe(0);
  });
  it('power steering: the driver keeps the feel\u2019s share, or what the assist can\u2019t give (its power ÷ the speed, capped turning slowly)', () => {
    const A = { ...S, assistPower: 600 };
    // Slowly (under its rated 360°/s): at most 600 ÷ 2π ≈ 95.5 N·m added; 40 N·m needs only the feel's 25 %.
    expect(assistMax(A, 0.1, 0)).toBeCloseTo(600 / (360 * DEG), 6);
    expect(driverShare(A, 40, 0.1, 0)).toBeCloseTo(10, 6);
    // Fast (720°/s): half that; 100 N·m leaves 100 − 47.7.
    expect(driverShare(A, 100, 720 * DEG, 0)).toBeCloseTo(100 - 600 / (720 * DEG), 6);
    // The taper: half the assist gone at 100 km/h.
    expect(assistMax(A, 0.1, 100 / 3.6)).toBeCloseTo(0.5 * assistMax(A, 0.1, 0), 6);
    // So the wheel that pushed a manual driver back turns with the assist.
    const l = steerLimit(A, -60, 0);
    expect(l.pushed).toBe(0);
    expect(l.up).toBeGreaterThan(0);
  });
});

const d0 = defaultDesign() as unknown as AppState;

describe('round 21: the tires\u2019 torque on the steering wheel', () => {
  it('a turn\u2019s side force behind the steering axis turns the wheel back toward center, more with more trail; matches the effort goal', () => {
    const { problem: p } = buildVehicleProblem(d0);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const asm = assembleVehicle(p, geoms as never)!;
    const table = steerTable(p, asm);
    const torque = tireSteerTorque(p, asm)!;
    expect(torque).not.toBeNull();
    const R = p.designs[p.roots.FL]!.profile.radius / 1000;
    // The body's frame as the world (o = identity): x left, y up, z forward; wheel centers where the corners put them.
    const tire = (id: 'FL' | 'FR', fy: number) => {
      const x = (id === 'FL' ? 1 : -1) * 0.6;
      return { load: 2000, normal: [0, 1, 0], contact: [x, 0, 0], wheelCenter: [x, R, 0], axis: [id === 'FL' ? 1 : -1, 0, 0], fx: 0, fy, capY: 1e9 } as never;
    };
    // A left turn's side force (to the left) on both fronts, straight ahead.
    const T = (tp: number, fy: number) => torque(0, { FL: tire('FL', fy), FR: tire('FR', fy) } as never, [1, 0, 0, 0], tp);
    const effUp = table.eff[table.eff.length - 1]! > table.eff[0]! ? 1 : -1;
    // + toward + rack; + rack turns the effective angle by effUp: back toward center from a left turn is −effUp.
    expect(Math.sign(T(0.02, 1000))).toBe(-effUp);
    expect(Math.abs(T(0.04, 1000))).toBeGreaterThan(Math.abs(T(0.02, 1000)));
    // Linear in the side force (the loads' jacking torques cancel straight ahead).
    expect(T(0.02, 2000) - T(0.02, 0)).toBeCloseTo(2 * (T(0.02, 1000) - T(0.02, 0)), 3);
    // The effort-at-speed goal's number for the same: 1000 N on each of two wheels at 20 mm of pneumatic trail.
    const st = asm.built.get(p.roots.FL)!.solve({ travel: 0 });
    const eff = steeringEffort(asm.built.get(p.roots.FL)!, st, { cFactor: p.steering!.cFactor, mu: 1, load: 2000, lateralG: 0.5, pneumaticTrail: 20 })!;
    expect(Math.abs(T(0.02, 1000) - T(0.02, 0))).toBeCloseTo(eff.atSpeed, 1);
  });
});
// (Manual steering unless `assisted`: the default car's fronts have power steering ticked since the per-corner tick.)
const run = (steer: Partial<Record<string, number>>, label = 'Autocross (simple)', assisted = false) => {
  const settings = Object.fromEntries(Object.entries(d0.settings).map(([k, v]) => [k, { ...v, powerSteering: assisted && v.steered }]));
  const s = { ...d0, settings, steer: { ...d0.steer, ...Object.fromEntries(Object.entries(steer).map(([k, v]) => [k, { text: String(v), value: v! }])) } } as AppState;
  const { problem: p } = buildVehicleProblem(s);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
  const t = { ...TEST_PRESETS.find((x) => x.label.startsWith(label))!.make(), id: 't' } as TestDesign;
  return runTest(p, geoms as never, t.segments.map((g) => segmentSpec(g, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false) });
};

describe('round 21: the default car drives with the steering\u2019s forces', () => {
  it('a light car on Autocross (simple): the effort is felt, within the driver\u2019s strength; a weak driver is held back', () => {
    const r = run({});
    const e = r.ride?.metrics?.steerEffort;
    // (Round 47, B11: the FSAE car's quicker 6:1 steering takes about 6.5 N·m at the wheel here; the weak driver 3 N·m.)
    const weak = run({ driverTorque: 3 });
    const w = weak.ride?.metrics?.steerEffort;
    expect(e).toBeDefined();
    expect(e!.torque).toBeGreaterThan(0.5);
    expect(e!.share).toBeLessThan(1);
    expect(w!.share).toBeGreaterThan(e!.share);
    expect(w!.limited).toBeGreaterThan(e!.limited);
    expect(weak.segments.some((x) => x.findings.some((f) => f.check === 'steerHeavy' && f.severity === 'fail'))).toBe(true);
    // The default power steering (400 W on the fronts) takes most of it: the same weak driver drives it.
    const helped = run({ driverTorque: 3 }, undefined, true);
    const h = helped.ride?.metrics?.steerEffort;
    expect(h!.torque).toBeLessThan(w!.torque);
    expect(h!.limited).toBeLessThan(w!.limited);
  }, slow(360000));
});
