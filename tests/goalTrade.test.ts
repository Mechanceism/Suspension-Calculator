/**
 * Round 40, X11: the Tests optimizer keeps a move by the goal list, level by level (the user: the sacrifice "able to be
 * more than just time").
 */
import { describe, expect, it } from 'vitest';
import { bestKept, goalPoints, judged, keeps, tradeText, GOAL_POINT, NO_POINTS, type GoalPoints, type Judged } from '../src/app/goalTrade';
import { newRow, starterGoals, withGoal } from '../src/app/goalList';
import type { VehicleProblem } from '../src/core/optimize/vehicle';

const J = (score: number, o: Partial<Judged> = {}): Judged => ({ score, fails: 0, must: 0, ifPossible: 0, goals: [], ...o });
const parts = { fails: 0, time: 100, reserve: 0.9, rest: 0.5 };

describe('keeping a move by the goal list', () => {
  it('Fails first, then Must, then the score, then If possible where the score is no worse', () => {
    expect(keeps(J(300, { fails: 0 }), J(100, { fails: 100 }))).toBe(true);
    expect(keeps(J(90, { fails: 100 }), J(100))).toBe(false);
    expect(keeps(J(110, { must: 1 }), J(100, { must: 3 }))).toBe(true);
    expect(keeps(J(90, { must: 3 }), J(100, { must: 1 }))).toBe(false);
    expect(keeps(J(99), J(100))).toBe(true);
    expect(keeps(J(100), J(100, { ifPossible: 2 }))).toBe(true);
    expect(keeps(J(100.5, { ifPossible: 0 }), J(100, { ifPossible: 2 }))).toBe(false);
    expect(keeps(J(100), J(100))).toBe(false);
    // The best of several, if better than the one kept.
    expect(bestKept([J(101), J(99.5), null, J(99.8)], J(100))).toBe(1);
    expect(bestKept([J(101), null], J(100))).toBe(-1);
  });

  it('the tests’ time and reserve count at their rows’ levels', () => {
    const rows = starterGoals();
    const pts: GoalPoints = { must: 0, normal: 4, ifPossible: 0, each: [] };
    expect(judged(parts, pts, rows)).toMatchObject({ score: 100 + 0.9 + 0.5 + 4, must: 0, ifPossible: 0 });
    const notRacing = withGoal(rows, 'testTime', { level: 'ifPossible' });
    expect(judged(parts, pts, notRacing)).toMatchObject({ score: 0.9 + 0.5 + 4, ifPossible: 100 });
    expect(judged(parts, NO_POINTS, withGoal(rows, 'testReserve', { level: 'must' }))).toMatchObject({ must: 0.9 });
  });

  it('a goal off by one tolerance step counts as 1 % of the time; one without a target by 1 % of its start', () => {
    expect(GOAL_POINT).toBe(1);
    const p = {
      designs: {},
      goals: [
        { kind: 'antiDive', target: 20, weight: 2 },
        { kind: 'lateralLimit', target: 0, weight: 1, level: 'must' },
        { kind: 'testReserve', target: 0, weight: 1 },
      ],
    } as unknown as VehicleProblem;
    const starts = new Map<string, number>();
    const at = (a: number, b: number) => goalPoints(p, { goals: [{ miss: a, cost: 0 }, { miss: b, cost: 0 }, { miss: 7, cost: 0 }], rest: 0 }, starts)!;
    const first = at(3, 10);
    expect(first.normal).toBeCloseTo(2 * (3 - 1), 9); // 2 steps past the tolerance, weight 2
    expect(first.must).toBeCloseTo(0, 9); // its start
    expect(first.each.map((e) => e.name)).toEqual(['Anti-dive', 'Cornering limit']);
    const later = at(0.5, 9.9);
    expect(later.normal).toBe(0); // met
    expect(later.must).toBeCloseTo(-1, 9); // 1 % better than its start
    expect(tradeText(judged(parts, first, []), judged(parts, later, []))).toContain('Anti-dive 2.0 steps off → met');
    expect(goalPoints(p, null, starts)).toBeNull();
  });

  it('a project without other goals on judges as the tests alone', () => {
    const rows = [newRow('testTime'), newRow('testReserve'), newRow('testPass')];
    const j = judged(parts, NO_POINTS, rows);
    expect(j.score).toBeCloseTo(parts.fails + parts.time + parts.reserve + parts.rest, 12);
  });
});

import { wayText } from '../src/app/panels/WayCheck';
describe('X8: what is in a goal’s way on the tests', () => {
  const free = { what: 'free', line: 0, by: [], bounds: [], ends: [], first: [] } as never;
  const d = (score: number, time: number, passed = true) => ({ judged: J(score), time, passed });
  const say = (driven?: Parameters<typeof wayText>[4]) => wayText(free, [] as never, () => true, {} as never, driven);
  it('says so when the tests are in the way, and when they aren’t', () => {
    expect(say({ now: d(100, 35.31), better: d(101, 35.72) })).toContain('The tests are in its way: the design that meets it drives 0.41 s slower');
    expect(say({ now: d(100, 35.31), better: d(99, 35.40) })).toContain('the tests aren’t either');
    expect(say({ now: d(100, 35.31), better: d(90, 35.2, false) })).toContain('fails a test');
    expect(say(null)).toContain('being driven on the tests');
    expect(say()).toContain('every small change was worse');
  });
});
