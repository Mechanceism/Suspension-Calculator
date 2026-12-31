/** Round 39, W1: the car behind every goal — each kind has one, whatever the suspension, and what it shows is what the goal's number says. */
import { describe, expect, it } from 'vitest';
import { carScene, timesFor, type CarFrame, type CarMark, type SceneInput } from '../src/app/goalCar';
import { aimOfGoal, aimOfLimit } from '../src/app/goalPicture';
import { cornerKindOf, LIST_KINDS, newRow, type GoalRow, type ListKind } from '../src/app/goalList';
import { buildVehicleProblem } from '../src/app/optimizer';
import { defaultDesign, useApp, type AppState } from '../src/app/store';
import { SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';
import { goalValue, sampleCorner } from '../src/core/optimize/corner';
import { evaluateVehicle, vehicleGoalValue } from '../src/core/optimize/vehicle';
import { deg } from '../src/core/suspension/characteristics';
import { CORNER_IDS, placement } from '../src/core/vehicle/vehicle';
import type { Vec3 } from '../src/core/math/vec3';
import { at } from './usualLimits';

const goal = (kind: ListKind, target: number, p: Partial<GoalRow> = {}): GoalRow => ({ ...newRow(kind), target: at(target), ...p });
const problem = buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
const geoms = Object.fromEntries(Object.entries(problem.designs).map(([r, d]) => [r, d!.geometry]));
const e = evaluateVehicle(problem, geoms)!;
const base = (kind: ListKind, p: Partial<SceneInput> = {}): SceneInput => ({ kind, aim: aimOfGoal(newRow(kind)), slope: 0, root: 'FL', p: problem, geoms, e, value: null, ...p });
const every = (o: unknown, bad: string[] = [], path = ''): string[] => {
  if (typeof o === 'number') { if (!Number.isFinite(o)) bad.push(path); } else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) every(v, bad, `${path}.${k}`);
  return bad;
};
const across = (s: NonNullable<ReturnType<typeof carScene>>) => [0, 0.13, 0.5, 0.87, 1].map((t) => s.control.lo + t * (s.control.hi - s.control.lo));
/** A wheel's toe and camber as drawn, °. */
const angles = (id: 'FL' | 'FR' | 'RL' | 'RR', axis: Vec3) => { const a = placement(id, 0).dir(axis); return { toe: deg(Math.atan2(a.z, a.x)), camber: -deg(Math.asin(a.y)) }; };
const marks = <T extends CarMark['t']>(f: CarFrame, t: T, role: string) => f.marks.filter((m): m is Extract<CarMark, { t: T }> => m.t === t && 'role' in m && m.role === role);

const missing: string[] = [];
describe('every goal has the car', () => {
  it.each(LIST_KINDS.map((k) => [k]))('%s: as a goal, as a limit, in a run, and in the Corner optimizer', (kind) => {
    for (const p of [{}, { aim: aimOfLimit({ min: at(-1), max: at(2) }) }, { was: geoms, root: 'RL' as const }, ...(cornerKindOf(kind) ? [{ e: null, rollAngle: 2 }] : [])]) {
      const s = carScene(base(kind, p))!;
      expect(s, kind).toBeTruthy();
      expect(every(s.fit)).toEqual([]);
      for (const x of across(s)) {
        const f = s.frame(x);
        expect(f.corners.map((c) => c.id)).toEqual([...CORNER_IDS]);
        expect(every(f)).toEqual([]);
        expect(every(s.read(x).map((r) => r.v ?? 0))).toEqual([]);
      }
    }
  }, 30000);
});
describe('every suspension type has it too', () => {
  it.each(SUSPENSION_KINDS.map((k) => [k]))('%s, front and rear', (kind) => {
    const first = useApp.getState();
    try {
      for (const axle of ['FL', 'RL'] as const) {
        useApp.setState(first, true);
        useApp.getState().setSuspensionKindFor(axle, kind);
        const p = buildVehicleProblem(useApp.getState()).problem, g = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry])), ev = evaluateVehicle(p, g);
        expect(ev, `${kind} ${axle}`).toBeTruthy();
        for (const k of LIST_KINDS) {
          const s = carScene(base(k, { p, geoms: g, e: ev, root: axle }));
          if (!s) { missing.push(`${kind} ${axle} ${k}`); continue; }
          for (const x of [s.control.lo, 0, s.control.hi]) expect(every(s.frame(x)), `${kind} ${axle} ${k} at ${x}`).toEqual([]);
        }
      }
    } finally { useApp.setState(first, true); }
    expect(missing.splice(0).join(', ')).toBe('');
  }, 60000);
});
describe('what is drawn is what the number says', () => {
  it('round times larger, within the room', () => { expect([timesFor(0.1, 14), timesFor(3, 14), timesFor(40, 14), timesFor(0, 14)]).toEqual([100, 3, 1, 100]); });
  it('bump steer: the wheels turn by the toe change, larger than life, and the target’s wheels stay straight', () => {
    const s = carScene(base('bumpSteer'))!, q = sampleCorner(geoms.FL!, { droop: -Math.abs(problem.droop), bump: Math.abs(problem.bump), samples: 9, goals: [{ kind: 'bumpSteer', target: 0, weight: 1 }] })!;
    const rest = angles('FL', s.frame(0).corners[0]!.axis).toe, end = s.frame(s.control.hi), toe = deg(q.chars.at(-1)!.toe - q.chars[q.i0]!.toe);
    expect(angles('FL', end.corners[0]!.axis).toe - rest).toBeCloseTo(s.times * toe, 4);
    expect(angles('FR', end.corners[1]!.axis).toe - rest).toBeCloseTo(s.times * toe, 4);
    expect(end.ghosts.filter((g) => g.role === 'aim').map((g) => Number((angles('FL', g.axis).toe - rest).toFixed(6)))[0]).toBeCloseTo(0, 5);
    expect(s.read(s.control.hi)[0]!.v).toBeCloseTo(toe, 6);
    expect(Math.max(...[s.control.lo, s.control.hi].map((x) => Math.abs(s.read(x)[0]!.v!)))).toBeCloseTo(Math.max(...q.chars.map((c) => Math.abs(deg(c.toe - q.chars[q.i0]!.toe)))), 6);
  });
  it('the body at the end of the slider is the load case’s own, times what it says', () => {
    for (const [kind, name, k] of [['roll', 'lateral', 'roll'], ['pitch', 'braking', 'pitch']] as const) {
      const s = carScene(base(kind))!, c = e.cases.find((q) => q.name === name)!;
      const rest = s.frame(0).body[k];
      expect(s.frame(s.control.hi).body[k]).toBeCloseTo(rest + s.times * (c.result.pose[k] - rest), 3);
      expect(s.read(s.control.hi)[0]!.v).toBeCloseTo(deg(c.result.pose[k]), 2);
    }
  });
  it('a roll target’s outline is at the target', () => {
    const s = carScene(base('roll', { aim: aimOfGoal(goal('roll', 1.5)) }))!, f = s.frame(s.control.hi);
    expect(deg(f.outlines.find((o) => o.role === 'aim')!.pose.roll)).toBeCloseTo(1.5 * s.control.hi * s.times, 6);
  });
  it('the tires’ loads and grip are the case’s', () => {
    const s = carScene(base('lltd'))!;
    expect(s.read(s.control.hi).find((r) => r.name === 'Front’s share')!.v).toBeCloseTo(vehicleGoalValue('lltd', problem, e)!, 1);
    const t = carScene(base('testPass'))!;
    expect(t.read(t.control.hi)[0]!.v).toBeCloseTo(vehicleGoalValue('testPass', problem, e)!, 0);
  });
  it('the limits end where the goals’ numbers are', () => {
    const l = carScene(base('lateralLimit'))!, r = carScene(base('rollover'))!, d = carScene(base('drop'))!, q = evaluateVehicle({ ...problem, goals: (['lateralLimit', 'rollover', 'drop'] as const).map((kind) => ({ kind, target: 0, weight: 1 })) }, geoms)!;
    expect(l.control.hi).toBeCloseTo(q.limit!.g, 6);
    expect(Math.max(l.read(l.control.hi)[0]!.v!, l.read(l.control.hi)[1]!.v!)).toBeCloseTo(100, 6);
    expect(r.control.hi).toBeLessThanOrEqual(q.liftOff!.g); expect(r.control.hi).toBeGreaterThan(q.liftOff!.g * 0.85);
    expect(d.read(d.control.lo)[0]!.v).toBeCloseTo(Math.max(0, q.drop!.height * 1000), 6);
    expect(d.read(d.control.hi)[0]!.v).toBe(0);
  });
  it('scrub radius and trail: the dot is where the axis meets the ground', () => {
    const s = carScene(base('scrubRadius', { aim: aimOfGoal(goal('scrubRadius', 25)) }))!, f = s.frame(0), c = f.corners[0]!.pts.contact;
    expect(c.x - marks(f, 'dot', 'now')[0]!.p.x).toBeCloseTo(goalValue('scrubRadius', sampleCorner(geoms.FL!, { droop: -10, bump: 10, samples: 3, goals: [{ kind: 'scrubRadius', target: 0, weight: 1 }] })!)!, 3);
    expect(c.x - marks(f, 'dot', 'aim')[0]!.p.x).toBeCloseTo(25, 3);
  });
  it('turning: the wheels go left, the inside one the most at a positive Ackermann', () => {
    const s = carScene(base('ackermann'))!, [i, o, p] = s.read(s.control.hi);
    expect(i!.v).toBeGreaterThan(5); expect(o!.v).toBeGreaterThan(5);
    expect(Math.sign(i!.v! - o!.v!)).toBe(Math.sign(p!.v!));
  });
});
