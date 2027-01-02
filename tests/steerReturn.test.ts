/**
 * Round 21, V3: the steering let go mid-turn. More trail brings the wheels back faster and swings them further past
 * center; friction stops a weak return short; caster on the default car (no caster, no trail) changes both — so caster
 * comes out of the *Back to center* and *Overshoot* goals instead of a target.
 */
import { describe, expect, it } from 'vitest';
import { steerReturn, returnTimeValue, type SteerReturnParams } from '../src/core/vehicle/steerReturn';
import { steerReturnOf } from '../src/core/optimize/shimmyOf';
import { vehicleGoalValue, evaluateVehicle, optimizeVehicle } from '../src/core/optimize/vehicle';
import { sampleCorner, goalValue } from '../src/core/optimize/corner';
import { slow } from './slow';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';

// A small road car at 80 km/h, let go in a 0.4 g turn.
const car: SteerReturnParams = { u: 80 / 3.6, ay: 0.4 * 9.81, m: 1200, Iz: 1800, a: 1.1, b: 1.5, Cf: 100000, Cr: 110000, trail: 0.03, inertia: 1.2, damping: 2, friction: 10 };

describe('round 21: the steering let go mid-turn', () => {
  it('comes back and swings past center; more trail is quicker and overshoots more', () => {
    const lo = steerReturn({ ...car, trail: 0.02 })!, hi = steerReturn({ ...car, trail: 0.06 })!;
    expect(lo.time).toBeLessThan(5);
    expect(hi.time).toBeLessThan(lo.time);
    expect(hi.overshoot).toBeGreaterThan(lo.overshoot);
    expect(Math.sign(lo.delta0)).toBe(1); // (a left turn steers left)
  });
  it('more damping overshoots less', () => {
    expect(steerReturn({ ...car, damping: 40 })!.overshoot).toBeLessThan(steerReturn({ ...car, damping: 0 })!.overshoot);
  });
  it('friction stronger than the trail\u2019s torque holds the wheel: it never comes back', () => {
    const r = steerReturn({ ...car, trail: 0.002, friction: 200 })!;
    expect(r.time).toBe(Infinity);
    expect(r.rest).toBeGreaterThan(90);
  });
  it('the default car (no caster): moving the upper ball joints back gives caster — quicker back to center, more overshoot', () => {
    const d0 = defaultDesign() as unknown as AppState;
    const { problem: p } = buildVehicleProblem(d0);
    const root = p.roots.FL, g = p.designs[root]!.geometry;
    const back = (mm: number) => ({ [root]: { ...g, uca: { ...g.uca, out: { ...g.uca.out, z: g.uca.out.z - mm } } } });
    const r0 = steerReturnOf(p)!, r1 = steerReturnOf(p, back(15) as never)!, r2 = steerReturnOf(p, back(40) as never)!;
    expect(r0).not.toBeNull();
    // As the goal reads it.
    const goal = returnTimeValue;
    // No caster: the friction holds the wheel where it was let go.
    expect(r0.rest).toBeGreaterThan(95);
    expect(goal(r1)).toBeLessThan(goal(r0));
    expect(goal(r2)).toBeLessThan(goal(r1));
    expect(r2.overshoot).toBeGreaterThanOrEqual(r1.overshoot);
    // The goals read the same.
    const e = evaluateVehicle(p, { [root]: g } as never);
    expect(vehicleGoalValue('returnOvershoot', p, e!)).toBeCloseTo(r0.overshoot, 6);
  });
  it('a wheel the friction holds still reads less with more trail (a slope for the optimizer), and meets the moving readings', () => {
    const held = [0.0005, 0.001, 0.0015].map((trail) => steerReturn({ ...car, trail, friction: 60 })!);
    for (const r of held) { expect(r.time).toBe(Infinity); expect(r.pull).toBeLessThan(1); }
    expect(returnTimeValue(held[1]!)).toBeLessThan(returnTimeValue(held[0]!));
    expect(returnTimeValue(held[2]!)).toBeLessThan(returnTimeValue(held[1]!));
    // At pull 1 the wheel just starts to move: the reading meets "not back, stopped where it began" (5 + 100 ÷ 10).
    expect(returnTimeValue({ time: Infinity, overshoot: 0, rest: 100, delta0: 0.1, pull: 1 })).toBeCloseTo(15, 9);
    // Turning further in (negative trail) reads worse still.
    const out = steerReturn({ ...car, trail: -0.01, friction: 10 })!;
    expect(out.pull).toBeLessThan(-1);
    expect(returnTimeValue(out)).toBeGreaterThan(returnTimeValue(held[0]!));
  });
  // The user: caster never changed. The default car with its default goals and free points: the optimizer gives it caster,
  // back to center well within the goal, the overshoot held at its limit.
  // (Manual steering: with the default power steering the efforts sit far under their goals and the optimizer stops
  // sooner, on less caster — the assisted case below.)
  const withPower = (on: boolean) => {
    const s = defaultDesign() as unknown as AppState;
    return { ...s, settings: Object.fromEntries(Object.entries(s.settings).map(([k, v]) => [k, { ...v, powerSteering: on && v.steered }])) } as AppState;
  };
  it('with power steering (the default), the optimizer still brings the wheel back within the goals', () => {
    const { problem: p0 } = buildVehicleProblem(withPower(true));
    const r = optimizeVehicle({ ...p0, maxIterations: 20 });
    const caster = goalValue('caster', sampleCorner(r.geometries[p0.roots.FL]! as never, { droop: -50, bump: 50, samples: 9, goals: [{ kind: 'caster', target: 0, weight: 1 }] })!)!;
    expect(caster).toBeGreaterThan(0.5);
    const e = evaluateVehicle(p0, r.geometries as never)!;
    expect(vehicleGoalValue('returnTime', p0, e)!).toBeLessThan(1.5);
    // (Round 47, B5: a new project holds bump steer to 2 at most. Measured: 16.0 % overshoot with the bump steer at
    // its 2; without that limit it got 14.3 % by raising the bump steer from 0.43 to 8.3 — the bad idea it stops.)
    expect(vehicleGoalValue('returnOvershoot', p0, e)!).toBeLessThan(16.5);
    expect(goalValue('bumpSteer', sampleCorner(r.geometries[p0.roots.FL]! as never, { droop: -50, bump: 50, samples: 9, goals: [{ kind: 'bumpSteer', target: 0, weight: 1 }] })!)!).toBeLessThan(2.05);
  }, slow(300000));
  it('the optimizer gives the default car caster under the default goals (no caster target)', () => {
    const { problem: p0 } = buildVehicleProblem(withPower(false));
    expect(p0.goals.map((g) => g.kind)).toEqual(expect.arrayContaining(['returnTime', 'returnOvershoot']));
    expect(p0.goals.some((g) => (g.kind as string) === 'caster')).toBe(false);
    const root = p0.roots.FL;
    const at = (kind: 'caster' | 'trail', g: never) => goalValue(kind, sampleCorner(g, { droop: -50, bump: 50, samples: 9, goals: [{ kind, target: 0, weight: 1 }] })!)!;
    const caster = (g: never) => at('caster', g);
    expect(Math.abs(caster(p0.designs[root]!.geometry as never))).toBeLessThan(0.1);
    // (Aimed at the limits themselves, no margin inside them, as before round 42.)
    const exact = { ...p0, goals: p0.goals.map((g) => ({ ...g, inside: 0 })) };
    const r = optimizeVehicle({ ...exact, maxIterations: 20 });
    // (Round 39: no limit is on by itself, and it gets there with less caster, 1.6°, and the trail it needs, 23 mm.)
    expect(caster(r.geometries[root]! as never)).toBeGreaterThan(1);
    expect(at('trail', r.geometries[root]! as never)).toBeGreaterThan(10);
    const e = evaluateVehicle(p0, r.geometries as never)!;
    expect(vehicleGoalValue('returnTime', p0, e)!).toBeLessThan(1.5);
    // (Round 47, B5: with the known bad ideas limited, 17.3 % here, 1.95° of caster; 15.1 % with no limits.)
    expect(vehicleGoalValue('returnOvershoot', p0, e)!).toBeLessThan(17.8);
    // G2 (round 42): with the default 5 % margin the overshoot is aimed at 14.25 % and gets under it, still by the trail
    // (22 mm). Measured: it gets there another way, −2.4° of caster with the trail from the spindle's offset. Round 47,
    // B5: a new project keeps the caster at 1° or more, and it gets 13.0 % with 1.6° and 12.7 mm of trail.
    const m = optimizeVehicle({ ...p0, maxIterations: 20 }), em = evaluateVehicle(p0, m.geometries as never)!;
    expect(at('trail', m.geometries[root]! as never)).toBeGreaterThan(10);
    expect(vehicleGoalValue('returnOvershoot', p0, em)!).toBeLessThan(14.25 + 0.5);
    expect(vehicleGoalValue('returnTime', p0, em)!).toBeLessThan(1.5);
  }, slow(600000));
});
