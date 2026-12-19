/**
 * Round 18, S1: every coordinate that isn't locked is free (±25 mm about where it is unless the user set its range);
 * setup values and the other adjustments only when freed. The user's optimizer said "no free coordinates" and couldn't run.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { defaultDesign, useApp, activePointKeys, layoutOf, mergedCorners, OPT_DEFAULT_RANGE, type AppState, type PointKey } from '../src/app/store';
import { newRow } from '../src/app/goalList';
import { buildProblem, buildVehicleProblem, designRoots, freeVehicleRanges, vehVarKey } from '../src/app/optimizer';
import { lockKeys, pointAxisLocked } from '../src/app/locks';
import { STATE_KEY } from '../src/app/anchors';

const reset = () => useApp.setState({ ...defaultDesign(), optUndo: null } as Partial<AppState>);
const st = () => useApp.getState();
const f = (v: number) => ({ text: String(v), value: v });

/** Every unlocked point axis of every design, as `root.point.axis`. */
function unlockedAxes(s: AppState): string[] {
  const all = mergedCorners(s);
  return designRoots(s).flatMap(({ root }) => {
    const g = all[root].geom;
    return activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle).flatMap((k) => ([0, 1, 2] as const)
      .filter((a) => !pointAxisLocked(s.locks, root, k, a, g.damperArm, g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle))
      .map((a) => `${root}.${STATE_KEY[k]}.${a}`));
  });
}

describe('unlocked = free', () => {
  beforeEach(reset);

  it('with nothing picked, the whole-car optimizer has every unlocked coordinate, ±25 mm about where it is, and can run', () => {
    expect(st().vehicleOptimizer.ranges).toEqual({});
    st().updateVehicleOptimizer((o) => ({ ...o, goals: [newRow('grip')] }));
    const b = buildVehicleProblem(st());
    expect(b.blockers).toEqual([]);
    const pts = b.problem.variables.filter((v) => !v.point.startsWith('dim:')).map((v) => `${v.root}.${v.point}.${v.axis}`);
    expect(pts.sort()).toEqual(unlockedAxes(st()).sort());
    expect(pts.length).toBeGreaterThan(20);
    // None of the adjustments unless freed.
    expect(b.problem.variables.some((v) => ['staticCamber', 'staticToe', 'tirePressure', 'rideHeight', 'springRate', 'barRate'].includes(v.point))).toBe(false);
    // The range: ±25 mm about the point.
    const v0 = b.problem.variables.find((v) => v.point === STATE_KEY.lcaOut)!;
    const now = mergedCorners(st())[v0.root].geom.points.lcaOut[v0.axis].value;
    expect(v0.lo).toBeCloseTo(now - OPT_DEFAULT_RANGE, 6);
    expect(v0.hi).toBeCloseTo(now + OPT_DEFAULT_RANGE, 6);
    // Default ranges aren't reported as skipped.
    expect(b.skippedLocked).toEqual([]);
  });

  it('a range the user set is kept; a locked coordinate leaves the problem; a freed adjustment joins it', () => {
    const root = designRoots(st())[0]!.root;
    st().updateVehicleOptimizer((o) => ({ ...o, goals: [newRow('grip')], ranges: { [vehVarKey(root, 'ucaOut', 1)]: { lo: f(100), hi: f(120) }, [`${root}.scalar.staticCamber`]: { lo: f(-2), hi: f(0) } } }));
    st().toggleLock(lockKeys.point(root, 'trOuter' as PointKey, 1));
    const vars = buildVehicleProblem(st()).problem.variables;
    const uca = vars.find((v) => v.root === root && v.point === STATE_KEY.ucaOut && v.axis === 1)!;
    expect([uca.lo, uca.hi]).toEqual([100, 120]);
    expect(vars.some((v) => v.root === root && v.point === STATE_KEY.trOuter && v.axis === 1)).toBe(false);
    expect(vars.some((v) => v.root === root && v.point === STATE_KEY.trOuter && v.axis === 0)).toBe(true);
    expect(vars.some((v) => v.root === root && v.point === 'staticCamber')).toBe(true);
  });

  it('the Corner optimizer: every unlocked coordinate of the active design, no setup values unless freed', () => {
    st().updateVehicleOptimizer((o) => ({ ...o, goals: [newRow('bumpSteer')] }));
    const b = buildProblem(st());
    expect(b.blockers).toEqual([]);
    const g = st().geom;
    const n = activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle).length * 3;
    expect(b.problem.variables.length).toBe(n);
    expect(b.problem.variables.some((v) => v.point === 'staticCamber')).toBe(false);
  });

  it('everything locked: the run is blocked with a reason that says how to unblock it', () => {
    const s = st();
    const all = mergedCorners(s);
    const keys = designRoots(s).flatMap(({ root }) => {
      const g = all[root].geom;
      return activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle).flatMap((k) => [0, 1, 2].map((a) => lockKeys.point(root, k, a as 0 | 1 | 2)));
    });
    s.setLocks(keys, true);
    st().updateVehicleOptimizer((o) => ({ ...o, goals: [newRow('grip')] }));
    expect(Object.keys(freeVehicleRanges(st()).ranges)).toEqual([]);
    expect(buildVehicleProblem(st()).blockers.join(' ')).toMatch(/Everything is locked/);
  });
});
