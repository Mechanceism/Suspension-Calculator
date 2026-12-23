// Round 23, step 5 (the user: a safety margin "would be a good idea for a goal"): the optimizer's goal to keep every
// part within its safety factor in the load cases, judged as the tests judge it.
import { describe, expect, it } from 'vitest';
import { evaluateVehicle, vehicleGoalValue, optimizeVehicle, VEHICLE_GOAL_META } from '../src/core';
import { slow } from './slow';
import { DEFAULT_STRENGTH } from '../src/core/suspension/strength';
import { SCOPED_GOALS } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { newRow, familyOf } from '../src/app/goalList';

function car(edit?: (d: ReturnType<typeof defaultDesign>) => void) {
  const d = defaultDesign();
  d.vehicleOptimizer.goals = [newRow('partStrength')];
  edit?.(d);
  const p = buildVehicleProblem(d as unknown as AppState).problem;
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
  return { p, geoms };
}

describe('the part strength goal', () => {
  it('a limit in its own group, scoped by corner; worked out only when asked', () => {
    expect(VEHICLE_GOAL_META.partStrength.limit).toBe(true);
    expect(VEHICLE_GOAL_META.partStrength.target).toBe(100);
    expect(SCOPED_GOALS).toContain('partStrength');
    expect(familyOf('partStrength')).toBe('strength');
    const { p, geoms } = car();
    expect(evaluateVehicle({ ...p, goals: [] }, geoms)!.parts).toBeUndefined();
  });

  it('the default car: every corner\u2019s parts worked out, none judged (all on the estimate); the outside corners loaded most in the turn', () => {
    const { p, geoms } = car();
    const e = evaluateVehicle(p, geoms)!;
    expect(e.parts!.length).toBeGreaterThan(40);
    for (const id of ['FL', 'FR', 'RL', 'RR'] as const) expect(e.parts!.some((x) => x.id === id)).toBe(true);
    expect(e.parts!.every((x) => !x.own)).toBe(true);
    expect(vehicleGoalValue('partStrength', p, e)).toBeNull();
    expect(Math.max(...e.parts!.map((x) => x.share))).toBeLessThan(1);
    // (A left turn loads the right side: in the cornering case alone the FR lower ball joint is the more loaded.)
    const turnOnly = { ...p, cases: { ...p.cases, brakingG: 0, accelG: 0, combined: undefined, exit: undefined } };
    const t = evaluateVehicle(turnOnly as typeof p, geoms)!;
    const bj = (id: string) => t.parts!.find((x) => x.id === id && x.part === 'lower ball joint')!.share;
    expect(bj('FR')).toBeGreaterThan(bj('FL'));
  });

  it('a part of its own too weak reads past 100 %, in its scope only; a factor of its own counts', () => {
    const base = car();
    const e0 = evaluateVehicle(base.p, base.geoms)!;
    const tie = e0.parts!.find((x) => x.id === 'FL' && x.part === 'tie rod')!;
    // Its strength set so it is at 2× its safety factor's load: 200 %.
    const strength = (spec: object) => ({ ...DEFAULT_STRENGTH, parts: { FL: { 'tie rod': spec } } });
    const weak = car((d) => { d.strength = strength({ source: 'estimate', factor: 1.5 * (2 / tie.share) }) as never; });
    const e = evaluateVehicle(weak.p, weak.geoms)!;
    expect(vehicleGoalValue('partStrength', weak.p, e)).toBeCloseTo(200, 6);
    // Linked front strengths: FR's tie rod too; the rear's scope has no part of its own to judge.
    expect(vehicleGoalValue('partStrength', weak.p, e, ['FR'])).toBeCloseTo(200, 6);
    expect(vehicleGoalValue('partStrength', weak.p, e, ['RL', 'RR'])).toBeNull();
    // Its own figures: 1 N would have broken it many times over.
    const tiny = car((d) => { d.strength = strength({ source: 'entered', tension: 1, compression: 1 }) as never; });
    expect(vehicleGoalValue('partStrength', tiny.p, evaluateVehicle(tiny.p, tiny.geoms)!)!).toBeGreaterThan(1e4);
  });

  it('the optimizer brings a part back within its factor: the coilover moved out along the arm carries less', () => {
    // Its own figures (an estimate follows the geometry: moving the mount would move it too). First 10 kN, to find its
    // load (FR shares FL's strengths: the more loaded of the two); then a strength it misses its factor by 8 %.
    const coilAt = (S: number) => car((d) => { d.strength = { ...DEFAULT_STRENGTH, parts: { FL: { 'coilover and its mounts': { source: 'entered', tension: S, compression: S } } } } as never; });
    const c1 = coilAt(10000);
    const s1 = vehicleGoalValue('partStrength', c1.p, evaluateVehicle(c1.p, c1.geoms)!)! / 100;
    const { p } = coilAt((10000 * s1) / 1.08);
    const x0 = p.designs.FL!.geometry.damper!.armPoint.x;
    const r = optimizeVehicle({ ...p, variables: [{ root: 'FL', point: 'damperArm', axis: 0, lo: x0 - 40, hi: x0 + 40 }], maxIterations: 8 });
    const g = r.goals.find((x) => x.kind === 'partStrength')!;
    expect(g.before).toBeCloseTo(108, 3);
    expect(g.after!).toBeLessThan(100.5);
    // Out along the arm (a bigger motion ratio): the left corner's x is outboard.
    expect(r.geometries.FL!.damper!.armPoint.x).toBeGreaterThan(x0);
  }, slow(240_000));
});
