/** Round 16, R5a: the key dimensions in the Corner optimizer. */
import { describe, it, expect, beforeEach } from 'vitest';
import { defaultDesign, useApp, toGeometry, mergedCorners, type AppState } from '../src/app/store';
import { newRow } from '../src/app/goalList';
import { buildProblem as buildProblem0, buildVehicleProblem as buildVehicleProblem0 } from '../src/app/optimizer';
import { onlyPicked } from './onlyPicked';
import { chooseDim } from '../src/app/keyDimActions';
import { geometryDimValue } from '../src/core/optimize/keyDims';
import { optimizeCorner, withVariables, getPoint } from '../src/core/optimize/corner';
import { dimRangeKey } from '../src/app/keyDims';
import { slow } from './slow';
// Round 18, S1: written when only the picked coordinates were free.
const buildVehicleProblem = (s: Parameters<typeof buildVehicleProblem0>[0], o?: Parameters<typeof buildVehicleProblem0>[1]) => buildVehicleProblem0(onlyPicked(s), o);
// Round 18, S1: written when only the picked coordinates were free.
const buildProblem = (s: Parameters<typeof buildProblem0>[0]) => buildProblem0(onlyPicked(s));

const reset = () => useApp.setState({ ...defaultDesign(), optUndo: null } as Partial<AppState>);
const st = () => useApp.getState();

describe('key dimensions in the Corner optimizer', () => {
  beforeEach(reset);

  it('a Find dimension of the design is a variable, as in the Whole car optimizer; its points\' X are set by it', () => {
    chooseDim('FL', 'frameLower', 'find');
    chooseDim('FL', 'track', 'find');
    st().updateOptimizer((o) => ({ ...o, ranges: { 'lcaFwd.x': { lo: { text: '0', value: 0 }, hi: { text: '500', value: 500 } }, 'lcaFwd.y': { lo: { text: '0', value: 0 }, hi: { text: '500', value: 500 } } } }));
    const c = buildProblem0(st());
    const pts = c.problem.variables.map((v) => `${v.point}.${v.axis}`);
    expect(pts).toContain('dim:frameLower.0');
    expect(pts).toContain('dim:track.0');
    expect(pts).toContain('lcaFwd.1');
    expect(pts).not.toContain('lcaFwd.0');
    expect(c.skippedDims).toEqual(['lcaFwd.x']);
    const v = buildVehicleProblem0(st()).problem.variables.filter((x) => x.point.startsWith('dim:'));
    const cv = c.problem.variables.filter((x) => x.point.startsWith('dim:'));
    expect(cv).toEqual(v.map(({ root: _r, ...rest }) => rest));
  });

  it('the car\'s own dimensions stay with the Whole car optimizer', () => {
    chooseDim('FL', 'wheelbase', 'find');
    expect(buildProblem(st()).problem.variables.some((v) => v.point.startsWith('dim:'))).toBe(false);
    expect(buildVehicleProblem(st()).problem.variables.some((v) => v.point === 'dim:wheelbase')).toBe(true);
  });

  it('a run moves the lower frame width for a roll-center goal, the pivots together', () => {
    chooseDim('FL', 'frameLower', 'find');
    st().updateVehicleOptimizer((o) => ({ ...o, goals: [{ ...newRow('rollCenter'), target: { text: '80', value: 80 } }] }));
    const c = buildProblem(st());
    expect(c.blockers).toEqual([]);
    const g = toGeometry(mergedCorners(st()).FL.geom);
    const r = optimizeCorner(c.problem);
    const i = c.problem.variables.findIndex((v) => v.point === 'dim:frameLower');
    const x = r.variables.map((v) => v.after);
    const L0 = geometryDimValue(g, 'frameLower', true), L1 = x[i]!;
    expect(Math.abs(L1 - L0)).toBeGreaterThan(1);
    const range = st().vehicleOptimizer.ranges[dimRangeKey('FL', 'frameLower')]!;
    expect(L1).toBeGreaterThanOrEqual(range.lo.value - 1e-6);
    expect(L1).toBeLessThanOrEqual(range.hi.value + 1e-6);
    const after = withVariables(g, c.problem.variables, x);
    const d = (id: 'lcaFwd' | 'lcaAft') => getPoint(after, id)!.x - getPoint(g, id)!.x;
    expect(d('lcaFwd')).toBeCloseTo((L1 - L0) / 2, 6); // mirrored: half each side
    expect(d('lcaAft')).toBeCloseTo(d('lcaFwd'), 9);
    expect(getPoint(after, 'wheelCenter')!.x).toBeCloseTo(g.wheel.center.x, 9);
  }, slow(60000));
});
