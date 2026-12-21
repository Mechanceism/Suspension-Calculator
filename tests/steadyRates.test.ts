/** Round 16, R5c: spring and anti-roll bar rates as variables of the Whole car optimizer (the steady stage). */
import { describe, it, expect, beforeEach } from 'vitest';
import { defaultDesign, useApp, mergedCorners, vehicleOptimizedPatch, type AppState } from '../src/app/store';
import { newRow } from '../src/app/goalList';
import { buildVehicleProblem as buildVehicleProblem0, vehScalarKey, vehUpdatesOf, vehVarLabel } from '../src/app/optimizer';
import { onlyPicked } from './onlyPicked';
import { adjustmentRanges } from '../src/app/testOptimize';
import { lockKeys } from '../src/app/locks';
import { problemAt, vehicleVariableValue, optimizeVehicle, evaluateVehicle, vehicleGoalValue, BAR_UNIT, geometriesAt } from '../src/core/optimize/vehicle';
import { slow } from './slow';
// Round 18, S1: written when only the picked coordinates were free.
const buildVehicleProblem = (s: Parameters<typeof buildVehicleProblem0>[0], o?: Parameters<typeof buildVehicleProblem0>[1]) => buildVehicleProblem0(onlyPicked(s), o);

const reset = () => useApp.setState({ ...defaultDesign(), vehOptUndo: null } as Partial<AppState>);
const st = () => useApp.getState();
const f = (v: number) => ({ text: String(v), value: v });
const free = (key: string, lo: number, hi: number) => st().updateVehicleOptimizer((o) => ({ ...o, ranges: { ...o.ranges, [key]: { lo: f(lo), hi: f(hi) } } }));

describe('spring and bar rates in the steady stage', () => {
  beforeEach(() => {
    reset();
    st().setShared('front', { antiRollBar: 'wheelRate' });
    st().setSharedField('front', 'arbRate', '15');
  });

  it('are variables: a design\'s spring, an axle\'s bar (only where there is one)', () => {
    free(vehScalarKey('FL', 'springRate'), 10, 60);
    free(vehScalarKey('FL', 'barRate'), 0, 45);
    free(vehScalarKey('RL', 'barRate'), 0, 45); // no rear bar: skipped
    const b = buildVehicleProblem(st());
    const v = b.problem.variables;
    expect(v.map((x) => `${x.root}.${x.point}`)).toEqual(['FL.springRate', 'FL.barRate']);
    expect(b.skippedLocked).toEqual([vehScalarKey('RL', 'barRate')]);
    expect(vehVarLabel(v[0]!)).toBe('FL spring rate');
    expect(vehVarLabel(v[1]!)).toBe('front anti-roll bar');
    const p = b.problem;
    expect(vehicleVariableValue(p, v[0]!)).toBe(mergedCorners(st()).FL.spring.springRate.value);
    expect(vehicleVariableValue(p, v[1]!)).toBe(15);
    const q = problemAt(p, [40, 25]);
    expect(q.designs.FL!.springRate).toBe(40);
    expect(q.shared.front.antiRollBar).toEqual({ kind: 'wheelRate', rate: 25 });
    // A locked spring stays.
    useApp.setState({ locks: { ...st().locks, [lockKeys.field('FL', 'spring', 'springRate')]: true } });
    expect(buildVehicleProblem(st()).problem.variables.map((x) => x.point)).toEqual(['barRate']);
  });

  it('a torsion bar\'s variable is in N·m/° (the app\'s unit)', () => {
    st().setShared('front', { antiRollBar: 'torsionBar' });
    free(vehScalarKey('FL', 'barRate'), 0, 20);
    const p = buildVehicleProblem(st()).problem;
    const v = p.variables[0]!;
    const now = st().shared.front.barRate.value;
    expect(vehicleVariableValue(p, v)).toBeCloseTo(now, 9);
    const q = problemAt(p, [now * 2]);
    expect(q.shared.front.antiRollBar.kind === 'torsionBar' && q.shared.front.antiRollBar.barRate).toBeCloseTo(now * 2 * BAR_UNIT, 6);
  });

  it('a stiffer front bar for less roll: the run raises it, applying sets the field, Undo puts it back', () => {
    free(vehScalarKey('FL', 'barRate'), 0, 60);
    st().updateVehicleOptimizer((o) => ({ ...o, goals: [{ ...newRow('roll'), target: f(0.5) }] }));
    const p = buildVehicleProblem(st()).problem;
    const e0 = evaluateVehicle(p, geometriesAt(p, [15]))!;
    const roll0 = vehicleGoalValue('roll', p, e0)!;
    const r = optimizeVehicle(p);
    const after = r.variables[0]!.after;
    expect(after).toBeGreaterThan(20);
    const e1 = evaluateVehicle(problemAt(p, [after]), geometriesAt(p, [after]))!;
    expect(vehicleGoalValue('roll', problemAt(p, [after]), e1)!).toBeLessThan(roll0);
    st().applyVehicleOptimized(vehUpdatesOf(p, p.variables, [after]));
    expect(st().shared.front.arbRate.value).toBeCloseTo(after, 1);
    st().undoVehicleOptimized();
    expect(st().shared.front.arbRate.value).toBe(15);
  }, slow(120000));

  it('a spring rate applies to its design, the others kept; Undo puts it back', () => {
    const k0 = mergedCorners(st()).FL.spring.springRate.value;
    const patch = vehicleOptimizedPatch(st(), [{ root: 'FL', key: 'springRate', axis: 0, value: 42.346 }]);
    useApp.setState(patch);
    expect(mergedCorners(st()).FL.spring.springRate.value).toBe(42.35);
    st().undoVehicleOptimized();
    expect(mergedCorners(st()).FL.spring.springRate.value).toBe(k0);
  });

  it('default ranges: the spring half to twice, the bar 0 to three times; the auto free-all leaves them out', () => {
    const r = adjustmentRanges(st());
    const k = mergedCorners(st()).FL.spring.springRate.value;
    expect(r[vehScalarKey('FL', 'springRate')]!.lo.value).toBeCloseTo(k / 2, 6);
    expect(r[vehScalarKey('FL', 'springRate')]!.hi.value).toBeCloseTo(k * 2, 6);
    expect(r[vehScalarKey('FL', 'barRate')]!.hi.value).toBeCloseTo(45, 6);
    expect(r[vehScalarKey('RL', 'barRate')]).toBeUndefined();
  });
});
