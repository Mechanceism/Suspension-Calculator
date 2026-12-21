// Round 16, R4 (the user: caster stays 0 — "theoretically fine here but practically bad"; a rollover margin): the
// Recentering goal (torque back to center, slow and at speed) and the Rollover goal (lift-off g, at least).
import { describe, it, expect } from 'vitest';
import {
  DoubleWishbone, characteristics, steeringEffort, steeringLoads, steeringMechanism, sampleCorner, goalValue,
  cornerGoalResiduals, optimizeCorner, getPoint, assembleVehicle, vehicleInputOf, liftOffG, evaluateVehicle, vehicleGoalValue,
  type DoubleWishboneGeometry,
} from '../src/core';
import { rolloverStats } from '../src/core/vehicle/rollover';
import { SAMPLE_LAYOUTS } from '../src/examples/sampleLayouts';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { newRow } from '../src/app/goalList';
import { slow } from './slow';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry; // KPI 6.1°, caster 0, trail 0, scrub 25 mm
const spec = { cFactor: 75, mu: 1, load: 3000, lateralG: 0.5, pneumaticTrail: 0 };
/** Move the upper ball joint rearward by dz (− = forward): caster and trail. */
const withCaster = (g: DoubleWishboneGeometry, dz: number): DoubleWishboneGeometry => ({ ...g, uca: { ...g.uca, out: { ...g.uca.out, z: g.uca.out.z - dz } } });

describe('recentering (R4)', () => {
  it('slow: the weight lift agrees with the vertical loads’ moments about the steering axes', () => {
    const corner = new DoubleWishbone(geom);
    const st = corner.solve({ travel: 0 });
    const e = steeringEffort(corner, st, spec, true)!;
    // By moments instead: the tire load at the contact, about the axis, at ± a quarter turn — this wheel at +r and
    // its mirror image (the other wheel) at −r; both push back toward center.
    const r = spec.cFactor / 4;
    const sw = [r, -r].map((x) => {
      const s = corner.solve({ ...st.inputs, rack: x }, st.poses);
      return steeringLoads(s, characteristics(s).contactPoint, { vertical: spec.load, lateral: 0, longitudinal: 0, pneumaticTrail: 0 }, steeringMechanism(corner), spec.cFactor).steeringWheelTorque;
    });
    expect(sw[0]!).toBeGreaterThan(0);
    expect(sw[1]!).toBeLessThan(0);
    expect(e.recenter!.slow).toBeGreaterThan(0.3);
    expect(e.recenter!.slow).toBeCloseTo(sw[0]! - sw[1]!, 2);
    // Twice the load: twice the torque. No recentering asked: not worked out.
    expect(steeringEffort(corner, st, { ...spec, load: 6000 }, true)!.recenter!.slow).toBeCloseTo(2 * e.recenter!.slow, 4);
    expect(steeringEffort(corner, st, spec)!.recenter).toBeUndefined();
  });

  it('at speed: nothing with caster 0 (no trail); caster gives it, negative caster turns it away', () => {
    const at = (g: DoubleWishboneGeometry) => {
      const corner = new DoubleWishbone(g);
      const st = corner.solve({ travel: 0 });
      return { e: steeringEffort(corner, st, spec, true)!, trail: characteristics(st).mechanicalTrail };
    };
    const zero = at(geom);
    expect(Math.abs(zero.trail)).toBeLessThan(0.5);
    expect(Math.abs(zero.e.recenter!.speed!)).toBeLessThan(0.05);
    const pos = at(withCaster(geom, 15)), neg = at(withCaster(geom, -15));
    expect(pos.trail).toBeGreaterThan(5);
    expect(pos.e.recenter!.speed!).toBeGreaterThan(0.5);
    // The same as the effort at speed (it is the same torque, with no pneumatic trail).
    expect(pos.e.recenter!.speed!).toBeCloseTo(pos.e.atSpeed, 6);
    expect(neg.e.recenter!.speed!).toBeLessThan(-0.5);
    // No check g: no at-speed part.
    const c = new DoubleWishbone(geom);
    expect(steeringEffort(c, c.solve({ travel: 0 }), { ...spec, lateralG: 0 }, true)!.recenter!.speed).toBeNull();
  });

  it('the goal: the target at speed, slow only back to center (the target with no check g); not steered: nothing', () => {
    const s = sampleCorner(withCaster(geom, 5), { droop: 0, bump: 0, goals: [{ kind: 'recentering', target: 1, weight: 1 }], steering: spec })!;
    const r = s.effort!.recenter!;
    expect(r.slow).toBeGreaterThan(0);
    expect(goalValue('recentering', s)).toBeCloseTo(r.speed!, 9);
    const res = cornerGoalResiduals({ kind: 'recentering', target: 1, weight: 1 }, s);
    expect(res).toEqual([(1 - r.speed!) / 0.05, 0]);
    expect(cornerGoalResiduals({ kind: 'recentering', target: 0.1, weight: 1 }, s)).toEqual([0, 0]);
    // No check g: the target is for the slow part.
    const away = sampleCorner(withCaster(geom, 20), { droop: 0, bump: 0, goals: [{ kind: 'recentering', target: 1, weight: 1 }], steering: { ...spec, lateralG: 0 } })!;
    expect(goalValue('recentering', away)).toBeCloseTo(away.effort!.recenter!.slow, 9);
    expect(cornerGoalResiduals({ kind: 'recentering', target: 1, weight: 1 }, away)).toEqual([(1 - away.effort!.recenter!.slow) / 0.05]);
    const unsteered = sampleCorner(geom, { droop: 0, bump: 0, goals: [{ kind: 'recentering', target: 1, weight: 1 }] })!;
    expect(cornerGoalResiduals({ kind: 'recentering', target: 1, weight: 1 }, unsteered)).toEqual([]);
  });

  it('the Corner optimizer gives a caster-0 design caster to come back at speed', () => {
    const v = getPoint(geom, 'ucaOut')!;
    const r = optimizeCorner({
      geometry: geom, droop: -30, bump: 30, steering: spec, keepClose: 0.01,
      variables: [{ point: 'ucaOut', axis: 2, lo: v.z - 40, hi: v.z + 40 }],
      goals: [{ kind: 'recentering', target: 1, weight: 1 }],
    });
    const s = sampleCorner(r.geometry, { droop: 0, bump: 0, goals: [{ kind: 'recentering', target: 1, weight: 1 }], steering: spec })!;
    expect(s.chars[s.i0]!.mechanicalTrail).toBeGreaterThan(3);
    expect(s.effort!.recenter!.speed!).toBeGreaterThan(0.95);
  }, slow(60_000));
});

describe('rollover goal (R4)', () => {
  const d = defaultDesign();
  d.vehicleOptimizer.goals = [newRow('rollover')];
  const p = buildVehicleProblem(d as AppState).problem;
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));

  it('the lift-off g: as Vehicle results → Rollover finds it', () => {
    const asm = assembleVehicle(p, geoms)!;
    const ref = rolloverStats(vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 }), 0)!;
    const l = liftOffG(p, asm)!;
    expect(ref.liftOffG).not.toBeNull();
    expect(l.g).toBeCloseTo(ref.liftOffG!, 1);
    expect(l.g).toBeLessThan(ref.ssf);
    // From a warm start nearby: the same, in fewer solves.
    const w = liftOffG(p, asm, { g: l.g * 1.02, pose: l.pose })!;
    expect(w.g).toBeCloseTo(l.g, 3);
    expect(w.solves).toBeLessThanOrEqual(l.solves);
  });

  it('only worked out when the goal is on; the value and the floor', () => {
    const e = evaluateVehicle(p, geoms)!;
    expect(e.liftOff).toBeDefined();
    const g = vehicleGoalValue('rollover', p, e)!;
    expect(g).toBeCloseTo(e.liftOff!.g, 9);
    const off = evaluateVehicle({ ...p, goals: [] }, geoms)!;
    expect(off.liftOff).toBeUndefined();
    expect(vehicleGoalValue('rollover', { ...p, goals: [] }, off)).toBeNull();
  });
});
