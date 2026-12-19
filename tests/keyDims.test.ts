import { describe, expect, it, beforeEach } from 'vitest';
import { defaultDesign, useApp, pickDesign, toGeometry, mergedCorners, type AppState, type DesignState } from '../src/app/store';
import { withGoal } from '../src/app/goalList';
import { buildVehicleProblem as buildVehicleProblem0, vehUpdatesOf, vehVarLabel } from '../src/app/optimizer';
import { onlyPicked } from './onlyPicked';
import { dimensionMoves, frameGroups, geometryDimValue, offeredDims, type KeyDim } from '../src/core/optimize/keyDims';
import { getPoint, withVariables, type Variable } from '../src/core/optimize/corner';
import { optimizeVehicle, problemAt, geometriesAt, type VehicleProblem } from '../src/core/optimize/vehicle';
import { dimRangeKey, dimState, dimValueNow, isMirrored } from '../src/app/keyDims';
import { chooseDim, setDimValue, setLinkOffset, findLinkOffset } from '../src/app/keyDimActions';
import { lockKeys, describeLock } from '../src/app/locks';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
// Round 18, S1: written when only the picked coordinates were free.
const buildVehicleProblem = (s: Parameters<typeof buildVehicleProblem0>[0], o?: Parameters<typeof buildVehicleProblem0>[1]) => buildVehicleProblem0(onlyPicked(s), o);

const reset = () => useApp.setState({ ...defaultDesign(), vehOptUndo: null } as Partial<AppState>);
const st = () => useApp.getState();
const geomFL = () => toGeometry(mergedCorners(st()).FL.geom);
const x = (id: Parameters<typeof getPoint>[1], g = geomFL()) => getPoint(g, id)!.x;
const dimVar = (d: KeyDim, lo: number, hi: number, extra: Partial<Variable> = {}): Variable => ({ point: `dim:${d}`, axis: 0, lo, hi, ...extra });

// Round 9, K2: key dimensions as optimizer variables.
describe('key dimensions in the geometry', () => {
  const g = toGeometry(defaultDesign().geom);

  it('groups the frame points and reads the widths, per corner or left to right', () => {
    const f = frameGroups(g);
    expect(f.lower!.points).toEqual(['lcaFwd', 'lcaAft']);
    expect(f.upper!.points).toEqual(['ucaFwd', 'ucaAft']);
    expect(offeredDims(g)).toEqual(['frameLower', 'frameUpper', 'frameOffset', 'track']);
    const lower = (getPoint(g, 'lcaFwd')!.x + getPoint(g, 'lcaAft')!.x) / 2;
    expect(geometryDimValue(g, 'frameLower')).toBeCloseTo(lower, 9);
    expect(geometryDimValue(g, 'frameLower', true)).toBeCloseTo(2 * lower, 9);
    expect(geometryDimValue(g, 'track', true)).toBeCloseTo(2 * g.wheel.center.x, 9);
    expect(geometryDimValue(g, 'frameOffset')).toBeCloseTo(geometryDimValue(g, 'frameUpper') - lower, 9);
  });

  it('moves the frame points together; the wheel stays, the arms change length', () => {
    const L = geometryDimValue(g, 'frameLower', true);
    const g2 = withVariables(g, [dimVar('frameLower', L - 50, L + 50, { mirror: true })], [L + 30]);
    for (const id of ['lcaFwd', 'lcaAft'] as const) expect(getPoint(g2, id)!.x - getPoint(g, id)!.x).toBeCloseTo(15, 9); // half each side
    for (const id of ['ucaFwd', 'ucaAft', 'lcaOut', 'wheelCenter'] as const) expect(getPoint(g2, id)!.x).toBeCloseTo(getPoint(g, id)!.x, 9);
    expect(geometryDimValue(g2, 'frameLower', true)).toBeCloseTo(L + 30, 9);
  });

  it('carries a linked upper along (lower + offset), or moves the offset alone', () => {
    const L = geometryDimValue(g, 'frameLower');
    const linked = dimensionMoves(g, [dimVar('frameLower', 0, 1, { link: 40 })], [L + 10]);
    const g2 = withVariables(g, [dimVar('frameLower', 0, 1, { link: 40 })], [L + 10]);
    expect(linked.get('lcaFwd')).toBeCloseTo(10, 9);
    expect(geometryDimValue(g2, 'frameUpper')).toBeCloseTo(L + 10 + 40, 9);
    const g3 = withVariables(g, [dimVar('frameOffset', -50, 50)], [25]);
    expect(geometryDimValue(g3, 'frameLower')).toBeCloseTo(L, 9);
    expect(geometryDimValue(g3, 'frameUpper')).toBeCloseTo(L + 25, 9);
  });

  it('track moves the wheel and upright; points on an arm keep their share along it', () => {
    const T = geometryDimValue(g, 'track');
    const g2 = withVariables(g, [dimVar('track', T - 50, T + 50)], [T + 20]);
    for (const id of ['wheelCenter', 'ucaOut', 'lcaOut', 'trOuter'] as const) expect(getPoint(g2, id)!.x - getPoint(g, id)!.x).toBeCloseTo(20, 9);
    for (const id of ['ucaFwd', 'lcaFwd', 'trInner'] as const) expect(getPoint(g2, id)!.x).toBeCloseTo(getPoint(g, id)!.x, 9);
    expect(g.damper?.arm).toBe('lca'); // the default's damper is on the lower arm
    const share = (getPoint(g, 'damperArm')!.x - geometryDimValue(g, 'frameLower')) / (getPoint(g, 'lcaOut')!.x - geometryDimValue(g, 'frameLower'));
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(1);
    expect(getPoint(g2, 'damperArm')!.x - getPoint(g, 'damperArm')!.x).toBeCloseTo(20 * share, 6);
  });

  it('wheelbase keeps the CG share; ground clearance keeps the rake', () => {
    const p = buildVehicleProblem(defaultDesign() as AppState).problem;
    const wb: VehicleProblem['variables'][number] = { root: 'FL', point: 'dim:wheelbase', axis: 0, lo: 0, hi: 5000 };
    const q = problemAt({ ...p, variables: [wb] }, [p.wheelbase * 1.1]);
    expect(q.wheelbase).toBeCloseTo(p.wheelbase * 1.1, 9);
    expect(q.cg.z / q.wheelbase).toBeCloseTo(p.cg.z / p.wheelbase, 9);
    const gc: VehicleProblem['variables'][number] = { root: 'FL', point: 'dim:groundClearance', axis: 0, lo: 0, hi: 500, ref: { front: 120, rear: 140 } };
    expect(problemAt({ ...p, variables: [gc] }, [100]).rideHeight).toEqual({ front: 100, rear: 120 });
  });
});

describe('key dimensions in the app', () => {
  beforeEach(reset);

  it('Known / Find / Not sure are a lock, a range, neither', () => {
    expect(isMirrored(st().links, 'FL')).toBe(true);
    expect(dimState(st(), 'FL', 'frameLower')).toBe('unsure');
    chooseDim('FL', 'frameLower', 'find');
    const key = dimRangeKey('FL', 'frameLower');
    const now = dimValueNow(st(), 'FL', 'frameLower');
    expect(st().vehicleOptimizer.ranges[key]).toMatchObject({ lo: { value: Number((now - 50).toFixed(1)) }, hi: { value: Number((now + 50).toFixed(1)) } });
    expect(dimState(st(), 'FL', 'frameLower')).toBe('find');
    chooseDim('FL', 'frameLower', 'known');
    expect(st().vehicleOptimizer.ranges[key]).toBeUndefined();
    expect(st().locks['FL.dim.frameLower']).toBe(true);
    chooseDim('FL', 'frameLower', 'unsure');
    expect(st().locks['FL.dim.frameLower']).toBeUndefined();
    chooseDim('FL', 'frameLower', 'known');
    expect(describeLock('FL.dim.frameLower', st().links).label).toBe('Frame width, lower · key dimension');
    chooseDim('FL', 'frameLower', 'unsure');
    chooseDim('FL', 'track', 'known');
    expect(st().locks[lockKeys.point('FL', 'wheelCenter', 0)]).toBe(true); // the wheel centers' X lock
  });

  it('a Find dimension is a variable; its points’ own X are skipped', () => {
    useApp.setState({ vehicleOptimizer: { ...st().vehicleOptimizer, ranges: { 'FL.lcaFwd.x': { lo: { text: '0', value: 0 }, hi: { text: '500', value: 500 } }, 'FL.lcaFwd.y': { lo: { text: '0', value: 0 }, hi: { text: '500', value: 500 } }, 'FL.scalar.rideHeight': { lo: { text: '50', value: 50 }, hi: { text: '200', value: 200 } } } } });
    chooseDim('FL', 'frameLower', 'find');
    chooseDim('FL', 'wheelbase', 'find');
    chooseDim('FL', 'groundClearance', 'find');
    expect(st().rideHeight.on).toBe(true); // held at the design position's ride height
    const b = buildVehicleProblem(st());
    const pts = b.problem.variables.map((v) => `${v.root}.${v.point}.${v.axis}`);
    expect(pts).toEqual(expect.arrayContaining(['FL.dim:frameLower.0', 'FL.dim:wheelbase.0', 'FL.dim:groundClearance.0', 'FL.lcaFwd.1']));
    expect(pts).not.toContain('FL.lcaFwd.0');
    expect(b.skippedDims).toEqual(expect.arrayContaining(['FL.lcaFwd.x', 'FL.scalar.rideHeight']));
    const lower = b.problem.variables.find((v) => v.point === 'dim:frameLower')!;
    expect(lower.mirror).toBe(true);
    expect(b.problem.variables.find((v) => v.point === 'dim:groundClearance')!.ref).toEqual({ front: st().rideHeight.front.value, rear: st().rideHeight.rear.value });
    expect(vehVarLabel(lower)).toBe('FL Frame width, lower');
    expect(vehVarLabel(b.problem.variables.find((v) => v.point === 'dim:wheelbase')!)).toBe('Wheelbase');
  });

  it('links the upper to the lower: it moves now and follows the lower; the offset can be found', () => {
    const L = dimValueNow(st(), 'FL', 'frameLower');
    chooseDim('FL', 'frameUpper', 'same');
    expect(dimState(st(), 'FL', 'frameUpper')).toBe('linked');
    expect(dimValueNow(st(), 'FL', 'frameUpper')).toBeCloseTo(L, 1);
    setDimValue('FL', 'frameLower', L + 20);
    expect(dimValueNow(st(), 'FL', 'frameLower')).toBeCloseTo(L + 20, 1);
    expect(dimValueNow(st(), 'FL', 'frameUpper')).toBeCloseTo(L + 20, 1);
    chooseDim('FL', 'frameUpper', 'offset');
    setLinkOffset('FL', 60);
    expect(dimValueNow(st(), 'FL', 'frameUpper')).toBeCloseTo(L + 80, 1);
    // Find the lower with the offset known: one variable, carrying the upper (link 60).
    chooseDim('FL', 'frameLower', 'find');
    let vars = buildVehicleProblem(st()).problem.variables;
    expect(vars.find((v) => v.point === 'dim:frameLower')!.link).toBe(60);
    expect(buildVehicleProblem(st()).skippedDims).toEqual([]);
    // The offset found too.
    findLinkOffset('FL', true);
    vars = buildVehicleProblem(st()).problem.variables;
    expect(vars.find((v) => v.point === 'dim:frameLower')!.link).toBeUndefined();
    expect(vars.find((v) => v.point === 'dim:frameOffset')).toMatchObject({ lo: 30, hi: 90 });
    // Unlinked: the offset range goes too.
    chooseDim('FL', 'frameUpper', 'unsure');
    expect(st().frameLinks.FL).toBeUndefined();
    expect(st().vehicleOptimizer.ranges[dimRangeKey('FL', 'frameOffset')]).toBeUndefined();
  });

  it('applies a result as point moves, wheelbase and ride heights — and undoes it', () => {
    const before = pickDesign(st());
    chooseDim('FL', 'frameLower', 'find');
    chooseDim('FL', 'frameUpper', 'same');
    chooseDim('FL', 'wheelbase', 'find');
    chooseDim('FL', 'groundClearance', 'find');
    const afterChoose = pickDesign(st());
    const p = buildVehicleProblem(st()).problem;
    const L = dimValueNow(st(), 'FL', 'frameLower');
    const values = p.variables.map((v) => (v.point === 'dim:frameLower' ? L + 40 : v.point === 'dim:wheelbase' ? p.wheelbase + 100 : v.point === 'dim:groundClearance' ? 90 : NaN));
    const ups = vehUpdatesOf(p, p.variables, values);
    const at = geometriesAt(p, values).FL!;
    const lcaFwd0 = x('lcaFwd'), ucaFwd0 = x('ucaFwd'), cgZ0 = st().vehicle.cgZ.value, wb0 = st().vehicle.wheelbase.value;
    const rake = st().rideHeight.rear.value - st().rideHeight.front.value;
    st().applyVehicleOptimized(ups);
    expect(x('lcaFwd')).toBeCloseTo(lcaFwd0 + 20, 1);
    expect(x('ucaFwd')).toBeCloseTo(ucaFwd0 + 20, 1); // the linked upper (same) followed
    expect(x('lcaFwd')).toBeCloseTo(getPoint(at, 'lcaFwd')!.x, 2);
    expect(st().vehicle.wheelbase.value).toBeCloseTo(wb0 + 100, 1);
    expect(st().vehicle.cgZ.value / st().vehicle.wheelbase.value).toBeCloseTo(cgZ0 / wb0, 3);
    expect(Math.min(st().rideHeight.front.value, st().rideHeight.rear.value)).toBeCloseTo(90, 1);
    expect(st().rideHeight.rear.value - st().rideHeight.front.value).toBeCloseTo(rake, 1);
    st().undoVehicleOptimized();
    expect(pickDesign(st()).vehicle).toEqual(afterChoose.vehicle);
    expect(x('lcaFwd')).toBeCloseTo(lcaFwd0, 6);
    expect(before.vehicle).toEqual(afterChoose.vehicle);
  });

  it('the optimizer finds a frame width within its range', () => {
    chooseDim('FL', 'frameLower', 'find');
    const key = dimRangeKey('FL', 'frameLower');
    const L = dimValueNow(st(), 'FL', 'frameLower');
    useApp.setState({ vehicleOptimizer: { ...st().vehicleOptimizer, ranges: { [key]: { lo: { text: String(L - 40), value: L - 40 }, hi: { text: String(L + 40), value: L + 40 } } },
      goals: withGoal(st().vehicleOptimizer.goals, 'inclination', { on: true, target: { text: '-2', value: -2 } }) } });
    const b = buildVehicleProblem(st());
    expect(b.blockers).toEqual([]);
    expect(b.problem.variables.map((v) => v.point)).toEqual(['dim:frameLower']);
    const r = optimizeVehicle({ ...b.problem, maxIterations: 6 });
    const v = r.variables[0]!;
    expect(v.after).toBeGreaterThanOrEqual(L - 40 - 1e-6);
    expect(v.after).toBeLessThanOrEqual(L + 40 + 1e-6);
    expect(Math.abs(v.after - L)).toBeGreaterThan(0.5); // it moved
    const g = r.geometries.FL!;
    expect(getPoint(g, 'lcaFwd')!.x - x('lcaFwd')).toBeCloseTo(getPoint(g, 'lcaAft')!.x - x('lcaAft'), 6); // together
    expect(geometryDimValue(g, 'frameLower', true)).toBeCloseTo(v.after, 6);
  });

  it('saves and loads the links and dimension ranges (format 56)', () => {
    chooseDim('FL', 'frameUpper', 'offset');
    setLinkOffset('FL', 35);
    findLinkOffset('FL', true);
    chooseDim('FL', 'track', 'find');
    const d = pickDesign(st()) as DesignState;
    const file = JSON.parse(JSON.stringify(serializeProject(d, 'K2')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    const back = importProject(file).design;
    expect(back.frameLinks).toEqual(d.frameLinks);
    expect(back.vehicleOptimizer.ranges[dimRangeKey('FL', 'track')]).toEqual(d.vehicleOptimizer.ranges[dimRangeKey('FL', 'track')]);
    expect(back.vehicleOptimizer.ranges[dimRangeKey('FL', 'frameOffset')]).toBeDefined();
    const old = { ...file, formatVersion: 55 };
    delete old.frameLinks;
    expect(importProject(old).design.frameLinks).toEqual({});
  });
});
