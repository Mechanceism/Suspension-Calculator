/**
 * Round 21, V3: the steering let go mid-turn. More trail brings the wheels back faster and swings them further past
 * center; friction stops a weak return short; caster on the default car (no caster, no trail) changes both — so caster
 * comes out of the *Back to center* and *Overshoot* goals instead of a target.
 */
import { describe, expect, it } from 'vitest';
import { appendFileSync } from 'fs';
import { steerReturn, type SteerReturnParams } from '../src/core/vehicle/steerReturn';
import { steerReturnOf } from '../src/core/optimize/shimmyOf';
import { vehicleGoalValue, evaluateVehicle } from '../src/core/optimize/vehicle';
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
    appendFileSync(new URL('../../steerProbe.txt', import.meta.url), `${JSON.stringify({ r0, r1, r2 })}\n`);
    expect(r0).not.toBeNull();
    // As the goal reads it: the time, or (stopped short by the friction) 5 s + where it stopped ÷ 10.
    const goal = (r: typeof r0) => (Number.isFinite(r.time) ? r.time : 5 + r.rest / 10);
    // No caster: the friction holds the wheel where it was let go.
    expect(r0.rest).toBeGreaterThan(95);
    expect(goal(r1)).toBeLessThan(goal(r0));
    expect(goal(r2)).toBeLessThan(goal(r1));
    expect(r2.overshoot).toBeGreaterThanOrEqual(r1.overshoot);
    // The goals read the same.
    const e = evaluateVehicle(p, { [root]: g } as never);
    expect(vehicleGoalValue('returnOvershoot', p, e!)).toBeCloseTo(r0.overshoot, 6);
  });
});
