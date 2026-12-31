/** Round 39, O6: what the Optimize tab's middle draws for a goal or a limit agrees with the numbers the optimizer uses. */
import { describe, expect, it } from 'vitest';
import { aimOfGoal, aimOfLimit, antiBasis, antiClash, antiLines, carCurveAim, carCurveOf, curveAim, curveOf, insideAngle, meets, scaleSpan } from '../src/app/goalPicture';
import { newRow, type GoalRow, type ListKind } from '../src/app/goalList';
import { buildVehicleProblem } from '../src/app/optimizer';
import { defaultDesign, toGeometry, type AppState } from '../src/app/store';
import { goalValue, sampleCorner } from '../src/core/optimize/corner';
import { evaluateVehicle, vehicleGoalValue } from '../src/core/optimize/vehicle';
import { ackermann } from '../src/core/suspension/derived';
import { steerReturnOf } from '../src/core/optimize/shimmyOf';
import { at } from './usualLimits';

const goal = (kind: ListKind, target: number, p: Partial<GoalRow> = {}): GoalRow => ({ ...newRow(kind), target: at(target), ...p });
const g = toGeometry(defaultDesign().geom);
const s = sampleCorner(g, { droop: -50, bump: 50, samples: 21, goals: [{ kind: 'camberGain', target: 0, weight: 1 }] })!;
const c = s.chars[s.i0]!;
const problem = buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
const designs = Object.fromEntries(Object.entries(problem.designs).map(([r, d]) => [r, d!.geometry]));
describe('anti angle and anti-dive on together', () => {
  // (Pivots tilted, so there is some of both.)
  const f = designs.FL!, tilted = { ...f, uca: { ...f.uca, fwd: { ...f.uca.fwd, y: f.uca.fwd.y - 12 }, aft: { ...f.uca.aft, y: f.uca.aft.y + 12 } } };
  it('the angle’s share is the anti-dive the car would have', () => {
    const q = sampleCorner(tilted, { droop: -10, bump: 10, samples: 3, goals: [{ kind: 'antiAngle', target: 0, weight: 1 }] })!, angle = goalValue('antiAngle', q)!;
    const ev = evaluateVehicle(problem, { ...designs, FL: tilted })!, dive = vehicleGoalValue('antiDive', problem, ev)!;
    expect(Math.abs(dive)).toBeGreaterThan(5);
    expect(antiClash([goal('antiAngle', angle), goal('antiDive', dive)], problem)).toBeNull();
    const clash = antiClash([goal('antiAngle', angle), goal('antiDive', dive + 30)], problem)!;
    expect(clash.angleAs[0]).toBeCloseTo(dive, 1);
    expect(clash.diveAsks).toEqual([dive + 30, dive + 30]);
  });
  it('not for the rear’s angle, a goal that is off, a range they share, or brakes on the chassis', () => {
    const angle = goal('antiAngle', 1), dive = goal('antiDive', 80), inboard = { ...problem, settings: { ...problem.settings, FL: { ...problem.settings.FL, brake: 'inboard' as const }, FR: { ...problem.settings.FR, brake: 'inboard' as const } } };
    expect(antiClash([angle, dive], problem)).toMatchObject({ angle: angle.id, dive: dive.id });
    expect(antiClash([{ ...angle, corners: ['RL', 'RR'] }, dive], problem)).toBeNull();
    expect(antiClash([{ ...angle, on: false }, dive], problem)).toBeNull();
    expect(antiClash([angle, { ...dive, range: true, lo: at(0), hi: at(90) }], problem)).toBeNull();
    expect(antiClash([angle, dive], inboard)).toBeNull();
  });
});
describe('what a row asks for', () => {
  it('a target, a range, a most, a least, as much as possible, a limit', () => {
    expect(aimOfGoal(goal('kpi', 8))).toMatchObject({ lo: 8, hi: 8, wants: 'within' });
    expect(aimOfGoal(goal('kpi', 8, { range: true, lo: at(9), hi: at(6) }))).toMatchObject({ lo: 6, hi: 9 });
    expect(aimOfGoal(goal('steeringEffort', 8, { lo: at(2) }))).toMatchObject({ lo: 2, hi: 8 });
    expect(aimOfGoal(goal('parkingEffort', 20, { lo: undefined }))).toMatchObject({ lo: -Infinity, hi: 20 });
    expect(aimOfGoal(goal('rollover', 1.2))).toMatchObject({ lo: 1.2, hi: Infinity });
    expect(aimOfGoal(goal('grip', 0)).wants).toBe('more');
    expect(aimOfLimit({ min: at(-4) })).toMatchObject({ lo: -4, hi: Infinity, limit: true });
  });
  it('met or not, within the tolerance', () => {
    const a = aimOfGoal(goal('kpi', 8));
    expect([meets(a, 8.05, 0.1), meets(a, 8.3, 0.1), meets(a, null), meets(aimOfGoal(goal('grip', 0)), 1)]).toEqual([true, false, null, null]);
  });
  it('the scale holds every value, with room', () => {
    const [lo, hi] = scaleSpan([2, null, 5], aimOfGoal(goal('kpi', 8)), 0.1);
    expect(lo).toBeLessThan(2); expect(hi).toBeGreaterThan(8);
  });
});

describe('the curves', () => {
  it('the slope drawn is the number reported', () => {
    for (const k of ['camberGain', 'casterGain', 'trackChange'] as const) {
      const q = curveOf(k, s)!;
      const fit = 100 * q.x.reduce((t, x, i) => t + x * q.y[i]!, 0) / q.x.reduce((t, x) => t + x * x, 0);
      expect(fit).toBeCloseTo(goalValue(k, s)!, 6);
      expect(q.y[s.i0]).toBe(0);
    }
  });
  it('a target is one line at its slope; a limit is a wedge, or for bump steer a strip', () => {
    const t = curveAim('camberGain', aimOfGoal(goal('camberGain', -2)), -2, [-50, 0, 50])!;
    expect(t.lo).toEqual(t.hi); expect(t.hi[2]).toBe(-1); expect(t.hi[0]).toBe(1);
    const l = curveAim('camberGain', aimOfLimit({ min: at(-4), max: at(-1) }), 0, [-50, 50])!;
    expect(l).toEqual({ lo: [0.5, -2], hi: [2, -0.5] });
    expect(curveAim('camberGain', aimOfLimit({ min: at(-4) }), 0, [-50, 50])).toEqual({ lo: [-Infinity, -2], hi: [2, Infinity] });
    expect(curveAim('bumpSteer', aimOfLimit({ max: at(0.2) }), 0, [-50, 50])).toEqual({ lo: [-0.2, -0.2], hi: [0.2, 0.2] });
  });
});

describe('the anti line', () => {
  it('goes through the side-view instant center, front or rear; twice the anti-dive is twice the slope', () => {
    const e = evaluateVehicle(problem, designs)!, value = vehicleGoalValue('antiDive', problem, e)!, x = e.chars.FL, R = g.wheel.radius;
    const line = (m: ReturnType<typeof antiLines>, role: string) => m.flatMap((q) => (q.t === 'line' && q.role === role ? [q] : []))[0]!;
    const m = antiLines('antiDive', R, x, aimOfGoal(goal('antiDive', 2 * value)), false, antiBasis('antiDive', problem, value, x)), [now, aim] = [line(m, 'now'), line(m, 'aim')];
    if (x.sideViewIC) expect((x.sideViewIC.y - x.contactPoint.y) / (x.contactPoint.z - x.sideViewIC.z)).toBeCloseTo(now.b.v / now.b.u, 4);
    expect(aim.b.v / aim.b.u).toBeCloseTo((2 * now.b.v) / now.b.u, 9);
    expect(line(antiLines('antiSquat', R, c, aimOfGoal(goal('antiSquat', 30)), true), 'now').b.u).toBeLessThan(0);
  });
});

// T10: the goals that had no picture.
describe('the pictures added after the trial', () => {
  const car = evaluateVehicle(problem, designs)!;
  it('the damper’s travel against the wheel’s: its slope at ride height is the motion ratio', () => {
    const m = sampleCorner(g, { droop: -50, bump: 50, samples: 21, goals: [{ kind: 'motionRatio', target: 0.7, weight: 1 }] })!, q = curveOf('motionRatio', m)!;
    const slope = (q.y[m.i0 + 1]! - q.y[m.i0 - 1]!) / (q.x[m.i0 + 1]! - q.x[m.i0 - 1]!);
    expect(slope).toBeCloseTo(goalValue('motionRatio', m)!, 3);
    const a = curveAim('motionRatio', aimOfGoal(goal('motionRatio', 0.7)), 0, [-10, 0, 10])!;
    expect(a.hi[2]).toBeCloseTo(7, 9); expect(a.lo).toEqual(a.hi);
  });
  it('the shimmy margin over the speeds: its lowest is the goal’s number', () => {
    const q = carCurveOf('shimmy', problem, designs)!;
    expect(Math.min(...q.y)).toBeCloseTo(vehicleGoalValue('shimmy', problem, car)!, 9);
    expect(carCurveAim('shimmy', aimOfGoal(goal('shimmy', 0.05)), q.x)!.lo[0]).toBe(0.05);
  });
  it('the steering let go: back within 10 % when the goal says, and as far past center', () => {
    // (No friction: the default car's little trail then does bring the wheels back.)
    const free = { ...problem, steerSystem: { ...problem.steerSystem!, friction: 0 } }, q = carCurveOf('returnTime', free, designs)!, r = steerReturnOf(free, designs)!;
    expect(q.y[0]).toBe(100); expect(q.x.at(-1)!).toBeGreaterThan(4.9);
    const back = q.x[q.y.findIndex((v) => v <= 10)]!;
    expect(Math.abs(back - r.time)).toBeLessThanOrEqual(0.0101);
    expect(-Math.min(...q.y)).toBeCloseTo(r.overshoot, 0);
    const a = carCurveAim('returnTime', aimOfGoal(goal('returnTime', 1.5)), [1, 2])!;
    expect(a.hi).toEqual([Infinity, 10]);
    expect(carCurveAim('returnOvershoot', aimOfGoal(goal('returnOvershoot', 15)), [1])!.lo).toEqual([-15]);
  });
  it('Ackermann: the inside wheel is at the share it says', () => {
    for (const p of [-20, 0, 45, 100]) expect(ackermann(insideAngle(p, 0.4, 2600, 1500), 0.4, 2600, 1500).percent).toBeCloseTo(p, 6);
  });
});
