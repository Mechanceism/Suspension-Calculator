/** Round 39, O6: what the Optimize tab's middle draws for a goal or a limit agrees with the numbers the optimizer uses. */
import { describe, expect, it } from 'vitest';
import { ackermannDrawing, aimOfGoal, antiBasis, aimOfLimit, carCurveAim, carCurveOf, caseFor, curveAim, curveOf, dropDrawing, frontDrawing, insideAngle, meets, pictureOf, scaleSpan, sideDrawing, tipDrawing, tireBars, type Drawing } from '../src/app/goalPicture';
import { LIST_KINDS, newRow, type GoalRow, type ListKind } from '../src/app/goalList';
import { buildVehicleProblem } from '../src/app/optimizer';
import { defaultDesign, toGeometry, type AppState } from '../src/app/store';
import { goalValue, sampleCorner } from '../src/core/optimize/corner';
import { evaluateVehicle, vehicleGoalValue, type VehicleGoalKind } from '../src/core/optimize/vehicle';
import { deg } from '../src/core/suspension/characteristics';
import { CORNER_IDS } from '../src/core/vehicle/vehicle';
import { ackermann } from '../src/core/suspension/derived';
import { steerReturnOf } from '../src/core/optimize/shimmyOf';
import { at } from './usualLimits';

const goal = (kind: ListKind, target: number, p: Partial<GoalRow> = {}): GoalRow => ({ ...newRow(kind), target: at(target), ...p });
const g = toGeometry(defaultDesign().geom);
const s = sampleCorner(g, { droop: -50, bump: 50, samples: 21, goals: [{ kind: 'camberGain', target: 0, weight: 1 }] })!;
const c = s.chars[s.i0]!;
const problem = buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
const designs = Object.fromEntries(Object.entries(problem.designs).map(([r, d]) => [r, d!.geometry]));
const lines = (d: Drawing, role: string) => d.marks.flatMap((m) => (m.t === 'line' && m.role === role ? [m] : []));
const span = (d: Drawing, role: string) => d.marks.flatMap((m) => (m.t === 'span' && m.role === role ? [m.to - m.from] : []))[0];
/** Lean from upright, °, + = top toward +u. */
const lean = (l: { a: { u: number; v: number }; b: { u: number; v: number } }) => deg(Math.atan2(l.b.u - l.a.u, l.b.v - l.a.v));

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
  it('the corner optimizer has no load cases to draw', () => {
    expect(pictureOf('grip', true)).toBeNull();
    expect(pictureOf('grip', false)).toBe('tires');
    // (T10; the user: "There are some goals that are missing visualizations".)
    for (const k of LIST_KINDS) expect(pictureOf(k, false), k).toBeTruthy();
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

describe('the corner drawn to scale', () => {
  it('kingpin angle, scrub radius and roll center are where the numbers say', () => {
    const k = frontDrawing('kpi', g, c, aimOfGoal(goal('kpi', 12)));
    expect(lean(lines(k, 'now')[0]!)).toBeCloseTo(-deg(c.kpi), 6);
    expect(lean(lines(k, 'aim')[0]!)).toBeCloseTo(-12, 6);
    const r = frontDrawing('scrubRadius', g, c, aimOfGoal(goal('scrubRadius', 25)));
    expect(span(r, 'now')).toBeCloseTo(-c.scrubRadius, 3);
    expect(span(r, 'aim')).toBeCloseTo(-25, 9);
    // (The line from the contact point to the roll center goes through the instant center.)
    const h = lines(frontDrawing('rollCenter', g, c, aimOfGoal(goal('rollCenter', 60))), 'now')[0]!;
    const ic = { u: c.frontViewIC!.x, v: c.frontViewIC!.y - c.groundY };
    expect(h.b).toEqual({ u: 0, v: c.rollCenterHeight });
    expect((ic.v - h.a.v) * (h.b.u - h.a.u)).toBeCloseTo((h.b.v - h.a.v) * (ic.u - h.a.u), 2);
  });
  it('caster and trail; the axis drawn is the solved one', () => {
    const d = sideDrawing('trail', g, c, aimOfGoal(goal('trail', 30)));
    const l = lines(d, 'now')[0]!;
    expect(lean(l)).toBeCloseTo(deg(c.caster), 6);
    const p = c.steeringAxis.point, v = p.y - c.groundY;
    expect(l.a.u + ((l.b.u - l.a.u) * v) / l.b.v).toBeCloseTo(c.contactPoint.z - p.z, 3);
    expect(span(d, 'now')).toBeCloseTo(-c.mechanicalTrail, 9);
  });
  it('the anti line goes through the side-view instant center, front or rear; twice the anti-dive is twice the slope', () => {
    const e = evaluateVehicle(problem, designs)!, value = vehicleGoalValue('antiDive', problem, e)!, x = e.chars.FL;
    const d = sideDrawing('antiDive', g, x, aimOfGoal(goal('antiDive', 2 * value)), false, antiBasis('antiDive', problem, value, x));
    const [now, aim] = [lines(d, 'now')[0]!, lines(d, 'aim')[0]!];
    if (x.sideViewIC) expect((x.sideViewIC.y - x.contactPoint.y) / (x.contactPoint.z - x.sideViewIC.z)).toBeCloseTo(now.b.v / now.b.u, 4);
    expect(aim.b.v / aim.b.u).toBeCloseTo((2 * now.b.v) / now.b.u, 9);
    expect(lines(sideDrawing('antiSquat', g, c, aimOfGoal(goal('antiSquat', 30)), true), 'now')[0]!.b.u).toBeLessThan(0);
  });
});

describe('the tires', () => {
  const p = problem, e = evaluateVehicle(p, designs)!;
  const value = (k: VehicleGoalKind) => vehicleGoalValue(k, p, e)!;
  it('what is drawn makes up the number reported', () => {
    const c0 = e.cases[caseFor('testPass', e.cases)]!;
    const used = tireBars('testPass', c0)!.values;
    expect(Math.max(...CORNER_IDS.map((id) => used[id]))).toBeCloseTo(value('testPass'), 6);
    const load = tireBars('lltd', e.cases[caseFor('lltd', e.cases)]!)!.values;
    const f = load.FR - load.FL, r = load.RR - load.RL;
    expect((100 * f) / (f + r)).toBeCloseTo(value('lltd'), 6);
    const w = e.cases.reduce((t, x) => t + x.weight, 0);
    const area = e.cases.reduce((t, x) => t + (x.weight / w) * CORNER_IDS.reduce((a, id) => a + tireBars('contactArea', x)!.values[id], 0), 0);
    expect(area).toBeCloseTo(value('contactArea'), 6);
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
  it('Ackermann: the wheels are at the share it says, and at 100 % their lines meet on the rear axle’s', () => {
    const o = 0.4;
    for (const p of [-20, 0, 45, 100]) expect(ackermann(insideAngle(p, o, 2600, 1500), o, 2600, 1500).percent).toBeCloseTo(p, 6);
    const none = aimOfGoal(goal('grip', 0)), ends = (p: number) => { const d = ackermannDrawing(p, none, 2600, 1500, { radius: 300, width: 200 }); return [lines(d, 'now')[0]!.b, lines(d, 'part').at(-1)!.b] as const; };
    const [i, out] = ends(100);
    expect(i.u).toBeCloseTo(out.u, 6); expect(i.v).toBe(0);
    // (Parallel wheels: a track apart.)
    const [i0, out0] = ends(0);
    expect(out0.u - i0.u).toBeCloseTo(1500, 6);
  });
  it('tipping: the line leans by the g, from the center of gravity to the ground', () => {
    const l = lines(tipDrawing(1.3, aimOfGoal(goal('rollover', 1.2)), 500, 750, { radius: 300, width: 200 }), 'now')[0]!;
    expect(l.a).toEqual({ u: 0, v: 500 }); expect(l.b.u).toBeCloseTo(650, 9); expect(l.b.v).toBe(0);
  });
  it('the drop: the car held that far off the ground', () => {
    const d = dropDrawing(0.4, aimOfLimit({ min: at(0.5) }), 2600, 300, { energy: 5000, sink: 80 });
    expect(d.marks.flatMap((m) => (m.t === 'circle' ? [m.p.v - m.r] : []))).toEqual([400, 400]);
    expect(d.note).toContain('80 mm');
    expect(dropDrawing(-0.1, aimOfGoal(goal('drop', 0.5)), 2600, 300).marks.some((m) => m.t === 'circle' && m.p.v === 300)).toBe(true);
  });
});
