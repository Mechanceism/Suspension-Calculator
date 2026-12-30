/**
 * Round 39, L3: dually tires — two of a tire side by side on a hub, each carrying by its own patch.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MF, mfLateral, mfLongitudinal, mfPeaks, mfSlipAngle, type TireGrip } from '../src/core/tire/magicFormula';
import { contactPatch, localPatch, roadPatch, sliceRadius, type TireProfile } from '../src/core/tire/geometry';
import { solveLoadedHeight, tireForce, tireRate, type TireForceModel } from '../src/core/tire/model';
import { dualGrip } from '../src/core/tire/scale';
import { thermalSpec } from '../src/core/tire/thermal';
import { parseTir } from '../src/core/tire/tir';
import { carWidthOf } from '../src/core/tests/rideWorld';
import { runTest } from '../src/core/tests/run';
import { buildVehicleProblem, isDual, tireGripForCorner } from '../src/app/optimizer';
import { importProject, serializeProject } from '../src/app/project';
import { overallTireWidth, pickDesign, toGeometry, toProfile, usualDualSpacing, useApp, type AppState } from '../src/app/store';
import { TEST_PRESETS, driverSpeedOf, planOption, segmentSpec, type TestDesign } from '../src/app/tests';
import { patchLoops } from '../src/app/viewport/patchShape';
import { dropHeightOf } from '../src/core/tests/drop';
import { worldCar } from '../src/core/tests/world';
import { surfaceMap } from '../src/core/tests/surface';
import { assembleVehicle } from '../src/core';
import { slow } from './slow';

const TIR = `[MDI_HEADER]
FILE_TYPE                = 'tir'
$ a comment line
[UNITS]
LENGTH                   = 'meter'
FORCE                    = 'newton'
ANGLE                    = 'radians'
[MODEL]
FITTYP                   = 61        $ MF 6.1
[DIMENSION]
UNLOADED_RADIUS          = 0.26
[OPERATING_CONDITIONS]
NOMPRES                  = 100000
[VERTICAL]
FNOMIN                   = 1000
[LONGITUDINAL_COEFFICIENTS]
PCX1 = 1.6
PDX1 = 1.2
PDX2 = -0.1
PKX1 = 25
PEX1 = 0
[LATERAL_COEFFICIENTS]
PCY1 = 1.4
PDY1 = 1.1
PDY2 = -0.1
PDY3 = 5
PEY1 = -0.5
PKY1 = -20
PKY2 = 1.8
PKY4 = 2
PKY6 = 1.0
PVY3 = 0.0
PPY3 = -0.2
[COMBINED]
RBY1 = 10
RCY1 = 1.0
RBX1 = 12
RCX1 = 1.0
`;
const one: TireProfile = { radius: 400, width: 235, shoulderRadius: 25, rimRadius: 216 };
const two: TireProfile = { ...one, dualSpacing: 270 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 450, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const models: [string, TireForceModel][] = [['a stiffness', { kind: 'stiffness', rate: 600 }], ['an air spring', gas]];

describe('two tires on a hub', () => {
  it.each(models)('%s: level, each carries half; twice the rate and the patch', (_n, m) => {
    const F = 12000, a = solveLoadedHeight(m, one, 0, F / 2), b = solveLoadedHeight(m, two, 0, F);
    expect(b.centerHeight).toBeCloseTo(a.centerHeight, 3);
    expect(b.patch.area).toBeCloseTo(2 * a.patch.area, 0);
    expect(tireRate(m, two, 0, F) / (2 * tireRate(m, one, 0, F / 2))).toBeCloseTo(1, 3);
    expect(b.patch.centroidS).toBeCloseTo(0, 6);
    expect(b.patch.sMax - b.patch.sMin).toBeGreaterThan(270 + 180);
  });

  it.each(models)('%s: leaned, each is its own tire that much higher or lower', (_n, m) => {
    const h = 385, tilt = 0.02, off = 135 * tilt, p = localPatch(two, h, tilt);
    const lone = (x: number) => tireForce(m, one, localPatch(one, x, tilt)).force;
    expect(tireForce(m, two, p).force).toBeCloseTo(lone(h - off) + lone(h + off), 6);
    // (The tilt lifts the outer one: the load moves to the inner.)
    expect(p.centroidS).toBeLessThan(0);
    // Far enough over, only the inner one touches.
    const q = localPatch(two, 402, 0.06);
    expect(q.pair!.map((x) => x.inContact)).toEqual([true, false]);
    expect(tireForce(m, two, q).force).toBeCloseTo(tireForce(m, one, localPatch(one, 402 - 135 * 0.06, 0.06)).force, 6);
  });

  it('a gap between them, and each on the road under it', () => {
    expect(sliceRadius(two, 0)).toBe(0);
    expect(sliceRadius(two, 135)).toBe(400);
    const flat = roadPatch(two, 385, 0, () => 0, 0, 50), half = roadPatch(two, 385, 0, (s: number) => (s > 0 ? 10 : 0), 10, 50), both = roadPatch(two, 385, 0, () => 10, 10, 50);
    const f = (r: typeof flat) => tireForce(gas, two, r.patch).force;
    expect((f(half) - f(flat)) / ((f(both) - f(flat)) / 2)).toBeCloseTo(1, 1);
    expect(half.patch.centroidS).toBeGreaterThan(0);
  });

  it('the patch is drawn as two, apart', () => {
    const at = (h: number, p = two) => contactPatch({ x: 0, y: h, z: 0 }, { x: 1, y: 0, z: 0 }, { point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } }, p);
    const c = at(385), loops = patchLoops(c.outline);
    expect(loops).toHaveLength(2);
    const area = (l: { x: number; z: number }[]) => Math.abs(l.slice(1).reduce((s, q, i) => s + l[i]!.x * q.z - q.x * l[i]!.z, 0)) / 2;
    expect((area(loops[0]!.loop) + area(loops[1]!.loop)) / c.area).toBeCloseTo(1, 1);
    expect(Math.max(...loops[0]!.loop.map((q) => q.x))).toBeLessThan(0);
    expect(Math.min(...loops[1]!.loop.map((q) => q.x))).toBeGreaterThan(0);
    expect(patchLoops(at(385, one).outline)).toHaveLength(1);
  });

  it('the heat goes into both', () => {
    const a = thermalSpec(one), b = thermalSpec(two);
    for (const k of Object.keys(a) as (keyof typeof a)[]) expect(b[k]).toBeCloseTo(2 * a[k], 6);
  });

  it.each([['the simple model', DEFAULT_MF as TireGrip], ['a measured .tir', parseTir(TIR, 'x.tir').model! as TireGrip]])('grip, %s: twice one tire at half the load', (_n, g) => {
    const d = dualGrip(g);
    for (const fz of [600, 1500, 3000]) for (const gamma of [0, 0.03]) {
      const all = { fz, gamma }, half = { fz: fz / 2, gamma };
      expect(mfLateral(d, 0.06, all)).toBeCloseTo(2 * mfLateral(g, 0.06, half), 4);
      expect(mfLongitudinal(d, 0.05, all)).toBeCloseTo(2 * mfLongitudinal(g, 0.05, half), 4);
      expect(mfPeaks(d, all).y / (2 * mfPeaks(g, half).y)).toBeCloseTo(1, 6);
      expect(mfPeaks(d, all).ky / (2 * mfPeaks(g, half).ky)).toBeCloseTo(1, 6);
      // (Less load on each: more grip than one tire with it all.)
      expect(mfPeaks(d, all).y).toBeGreaterThan(mfPeaks(g, all).y);
      const f = mfPeaks(d, all).y / 2;
      expect(mfSlipAngle(d, f, all)).toBeCloseTo(mfSlipAngle(g, f / 2, half), 6);
    }
    expect(dualGrip(g)).toBe(d);
  });
});

describe('in the car', () => {
  const S = () => useApp.getState();
  beforeEach(() => useApp.setState(useApp.getInitialState(), true));
  const rearDual = () => { S().setLink('rearFromFront', false); S().setActiveCorner('RL'); S().setDual(true); };

  it('the rear axle: its sizes, its grip, its mass; and back to one', () => {
    const before = S().corners.RL.spring.unsprungMass.value, width = carWidthOf(buildVehicleProblem(S()).problem)!;
    rearDual();
    const w = toProfile(S().geom).width;
    expect(S().geom.dual!.spacing.value).toBe(usualDualSpacing(w));
    expect(toProfile(S().geom).dualSpacing).toBe(usualDualSpacing(w));
    expect(overallTireWidth(S().geom)).toBe(w + usualDualSpacing(w));
    expect(S().spring.unsprungMass.value).toBeGreaterThan(before + 5);
    expect((['FL', 'FR', 'RL', 'RR'] as const).map((id) => isDual(S(), id))).toEqual([false, false, true, true]);
    expect(tireGripForCorner(S(), 'RR')).toBe(dualGrip(tireGripForCorner(S(), 'FL')));
    const p = buildVehicleProblem(S()).problem;
    expect(p.designs.RL!.profile.dualSpacing).toBe(usualDualSpacing(w));
    expect(p.tireGripRear).toEqual(tireGripForCorner(S(), 'RL'));
    expect(p.tireGripCorners!.RR).toEqual(tireGripForCorner(S(), 'RR'));
    expect(carWidthOf(p)! - width).toBeCloseTo(usualDualSpacing(w) / 1000, 6);
    S().setDual(false);
    expect(S().geom.dual).toBeUndefined();
    expect(S().spring.unsprungMass.value).toBeCloseTo(before, 1);
  });

  it('sits either side of the hub’s face, whatever the wheel offset', () => {
    S().setScalar('wheelOffset', '40');
    const at = S().geom.points.wheelCenter[0].value;
    expect(toGeometry(S().geom).wheel.center.x).toBeLessThan(at - 30);
    S().setDual(true);
    expect(toGeometry(S().geom).wheel.center.x).toBeCloseTo(at, 9);
  });

  it('saved and opened', () => {
    rearDual(); S().setDualSpacing('300');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(S()), 'Truck', { tests: true })))).design;
    expect(back.corners.RL.geom.dual!.spacing.value).toBe(300);
    expect(back.corners.FL.geom.dual).toBeUndefined();
  });

  it('leaned, it rests in the drive on what the steady car says, and has a drop height', () => {
    rearDual(); S().setScalar('staticCamber', '-2');
    const { problem: p } = buildVehicleProblem(S() as AppState), geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry])) as never;
    const c = worldCar(p, assembleVehicle(p, geoms)!, surfaceMap([{ distance: 60, path: 'straight', radius: 0, grade: 0, bank: 0 }])), e = c.evaluate(c.place(10));
    for (const id of ['FL', 'FR', 'RL', 'RR'] as const) {
      expect(c.staticLoad[id]).toBeGreaterThan(400);
      expect(e.tires[id].load / c.staticLoad[id]).toBeCloseTo(1, 1);
    }
    expect(dropHeightOf(p, geoms)).toHaveProperty('height');
  }, slow(60000));

  it('drives a test, the same time twice', () => {
    rearDual();
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Balanced'))!.make(), id: 'b' } as TestDesign;
    const go = () => {
      const { problem: p } = buildVehicleProblem(S() as AppState), geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
      return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: t.onFail, speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
    };
    const a = go(), b = go();
    expect(a.ride!.frames.length).toBeGreaterThan(20);
    expect(a.ride!.frames.at(-1)!.t).toBe(b.ride!.frames.at(-1)!.t);
  }, slow(120000));
});
