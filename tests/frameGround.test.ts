import { describe, expect, it } from 'vitest';
import { defaultDesign, type AppState, type DesignState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { assembleVehicle, designRideHeight, solveCase, type VehicleProblem } from '../src/core/optimize/vehicle';
import { frameMounts, frameRail, frameClearance, groundPlane, lowestPart, movingParts } from '../src/core/vehicle/frame';
import { classifyState, CHECK_META, PROFILES } from '../src/core/tests/checks';
import { runTest } from '../src/core';
import { newSegment, segmentSpec, defaultChecks, type TestDesign } from '../src/app/tests';
import { serializeProject, importProject } from '../src/app/project';
import { designFrameRail } from '../src/app/frame';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp } from '../src/app/store';
import { RideHeightPanel } from '../src/app/panels/RideHeightPanel';
import { slow } from './slow';

const MPH = 0.44704;
const geomsOf = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
const withRide = (d: DesignState, r: Partial<DesignState['rideHeight']>): DesignState => ({ ...d, rideHeight: { ...d.rideHeight, ...r } });
const fld = (v: number) => ({ text: String(v), value: v });

// Round 9, K1: frame bottom, ride height, ground clearance, Frame hits the ground.
describe('the frame bottom', () => {
  it('is the lowest frame mount (not a moving part), less the offset', () => {
    const p = buildVehicleProblem(defaultDesign() as AppState).problem;
    const g = p.designs.FL!.geometry;
    const mounts = frameMounts(g);
    expect(mounts.map((m) => m.name)).toEqual(expect.arrayContaining(['upper arm pivot', 'lower arm pivot']));
    expect(movingParts(g).map((m) => m.name)).toEqual(expect.arrayContaining(['upper ball joint', 'lower ball joint', 'tie rod end']));
    const rail = frameRail(p, geomsOf(p))!;
    expect(rail.front.y).toBeCloseTo(Math.min(...mounts.map((m) => m.p.y)), 9);
    expect(rail.front.name).toBe('lower arm pivot');
    expect(rail.rear.z).toBeCloseTo(rail.front.z - p.wheelbase, 6); // the same design at the rear
    const lower = frameRail({ ...p, frameOffset: 20 }, geomsOf(p))!;
    expect(lower.front.y).toBeCloseTo(rail.front.y - 20, 9);
    expect(lowestPart(p, geomsOf(p))!.name).toBe('lower ball joint');
  });

  it('sets the ride height: the design one is the frame bottom above the ground, and a set one is where it rests', () => {
    const d = defaultDesign();
    const p = buildVehicleProblem(d as AppState).problem;
    const asm = assembleVehicle(p, geomsOf(p))!;
    const design = designRideHeight(p);
    expect(design.front).toBeCloseTo(-asm.groundY + asm.frame!.front.y, 9);
    // 10 mm of frame offset: the frame bottom is 10 mm lower, the car doesn't move.
    const q = buildVehicleProblem(withRide(d, { offset: fld(10) }) as AppState).problem;
    expect(designRideHeight(q).front).toBeCloseTo(design.front - 10, 9);
    // A set ride height 20 mm under the design one: 20 mm into bump at rest, with or without an offset.
    for (const off of [0, 10]) {
      const r = buildVehicleProblem(withRide(d, { on: true, front: fld(design.front - off - 20), rear: fld(design.rear - off - 20), offset: fld(off) }) as AppState).problem;
      const rest = solveCase(r, assembleVehicle(r, geomsOf(r))!, { name: 'rest', kind: 'lateral', g: 0, lateralG: 0, brakingG: 0, accelG: 0 })!;
      expect(rest.result.corners.FL.travel).toBeCloseTo(20, 0);
    }
  }, slow(60000));

  it('older files: a set ride height (then the chassis reference\'s) is converted, so the car sits where it did', () => {
    const d = withRide(defaultDesign(), { on: true, front: fld(90), rear: fld(95) });
    const file = JSON.parse(JSON.stringify(serializeProject(d, 'R')));
    expect(importProject(file).design.rideHeight).toEqual(d.rideHeight); // now: as saved
    const old = { ...file, formatVersion: 54 };
    delete old.rideHeight.offset;
    const back = importProject(old);
    const rail = designFrameRail(d, 0)!;
    expect(back.design.rideHeight.front.value).toBeCloseTo(90 + rail.front.y, 1);
    expect(back.design.rideHeight.rear.value).toBeCloseTo(95 + rail.rear.y, 1);
    expect(back.design.rideHeight.offset.value).toBe(0);
    expect(back.warnings.some((w) => w.startsWith('Ride height is now measured to the frame bottom'))).toBe(true);
    // The same rest travel as the chassis reference at 90 mm used to give: 90 − (−groundY).
    const p = buildVehicleProblem({ ...d, ...back.design } as AppState).problem;
    const rest = solveCase(p, assembleVehicle(p, geomsOf(p))!, { name: 'rest', kind: 'lateral', g: 0, lateralG: 0, brakingG: 0, accelG: 0 })!;
    const groundY = assembleVehicle(p, geomsOf(p))!.groundY;
    expect(rest.result.corners.FL.travel).toBeCloseTo(-groundY - 90, 0);
    // Not set: nothing to convert.
    const off = importProject({ ...JSON.parse(JSON.stringify(serializeProject(defaultDesign(), 'R'))), formatVersion: 54 });
    expect(off.design.rideHeight.front.value).toBe(100);
  }, slow(60000));
});

describe('frame clearance', () => {
  const rail = { front: { x: 200, y: 40, z: 100, name: 'a' }, rear: { x: 200, y: 40, z: -1500, name: 'a' }, offset: 0 };
  it('level: the frame bottom above the ground; rolled: the low side; a hump between the axles: high-centred', () => {
    expect(frameClearance(rail, { heave: 0, roll: 0, pitch: 0 }, () => -100).clearance).toBeCloseTo(140, 9);
    const rolled = frameClearance(rail, { heave: 0, roll: 0.05, pitch: 0 }, () => -100);
    expect(rolled.side).toBe('right'); // + roll = top toward −X: the right side goes down
    expect(rolled.clearance).toBeCloseTo(140 - 200 * Math.sin(0.05), 0);
    const hump = frameClearance(rail, { heave: 0, roll: 0, pitch: 0 }, (_x, z) => -100 + 160 * Math.max(0, 1 - Math.abs(z + 700) / 400));
    expect(hump.clearance).toBeLessThan(0);
    expect(hump.share).toBeCloseTo(0.5, 1);
  });

  it('the ground plane through the wheels: bilinear between the four corners', () => {
    const g = groundPlane(-100, { FL: 10, FR: 0, RL: 30, RR: 20 }, 1600, 600);
    expect(g(600, 0)).toBeCloseTo(-90, 9);
    expect(g(-600, -1600)).toBeCloseTo(-80, 9);
    expect(g(0, -800)).toBeCloseTo(-85, 9);
  });

  it('a Fail by default in every profile; the finding says where and how far', () => {
    for (const pr of Object.values(PROFILES)) expect(pr.checks.frameGround.severity).toBe('fail');
    expect(CHECK_META.frameGround.label).toBe('Frame hits the ground');
    const facts = { result: { converged: true, corners: {} } as never, lateralG: 0, rolloverG: 1, weight: 1, brakeForce: 0, requiredG: 0, availableG: 1 };
    const on = (clearance: number) => classifyState({ ...facts, result: null, frame: { clearance, where: 'between the axles (left)' } }, defaultChecks()).filter((f) => f.check === 'frameGround');
    // (result null = can't settle, so only the solve-free checks; frame facts are judged with a solved state)
    expect(on(-12)).toEqual([]);
    const solved = buildVehicleProblem(defaultDesign() as AppState).problem;
    const r = solveCase(solved, assembleVehicle(solved, geomsOf(solved))!, { name: 'rest', kind: 'lateral', g: 0, lateralG: 0, brakingG: 0, accelG: 0 })!.result;
    const at = (clearance: number) => classifyState({ ...facts, result: r, frame: { clearance, where: 'between the axles (left)' } }, defaultChecks()).filter((f) => f.check === 'frameGround');
    expect(at(5)).toEqual([]);
    expect(at(-12)).toEqual([{ check: 'frameGround', severity: 'fail', text: 'The frame hits the ground between the axles (left) (12 mm into it)', corners: undefined }]);
  }, slow(60000));
});

describe('in the tests', () => {
  const test = (segs: ReturnType<typeof newSegment>[]): TestDesign => ({ id: 't', name: 't', segments: segs, checks: defaultChecks() } as unknown as TestDesign);
  const frameFindings = (d: DesignState, t: TestDesign, ride: boolean) => {
    const p = buildVehicleProblem(d as AppState).problem;
    const r = runTest(p, geomsOf(p), t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', ride, handling: false });
    return r.segments.flatMap((s) => s.findings).filter((f) => f.check === 'frameGround');
  };

  it('steady: braking hard with the frame 5 mm off the ground, the nose dives onto it', () => {
    const d = defaultDesign();
    const design = designRideHeight(buildVehicleProblem(d as AppState).problem);
    const low = withRide(d, { offset: fld(design.front - 5) }); // (the default car is stiff: 0.8 g dives the front ≈ 10 mm)
    const brake = newSegment({ name: 'Brake', distance: { text: '45', value: 45 }, speedStart: { text: '', value: 60 * MPH }, speedEnd: { text: '0', value: 0 } });
    const f = frameFindings(low, test([brake]), false);
    expect(f.length).toBeGreaterThan(0);
    expect(f[0]!.text).toMatch(/^The frame hits the ground (at|behind) the front axle/);
    expect(frameFindings(d, test([brake]), false)).toEqual([]);
  }, slow(120000));

  it('over time: a sharp crest high-centres a low frame between the axles; a gentle one doesn\'t', () => {
    // The default car with its frame 60 mm under the lower arm pivots: ≈ 83 mm of frame clearance. A sharp
    // 15 % crest puts the road ≈ 115 mm above the line between the axles at mid-wheelbase; a 6 % one ≈ 46 mm.
    // (Slowly: faster, the front wheels drop off the crest and the body rides over it.)
    const d = withRide(defaultDesign(), { offset: fld(60) });
    // (Sharp: rounding None — round 16, R7: new tests round their crests.)
    const crest = (pct: number) => ({ ...test([
      newSegment({ name: 'Up', distance: { text: '20', value: 20 }, speedStart: { text: '', value: 2 }, speedEnd: { text: '', value: 2 }, grade: { text: String(pct), value: pct } }),
      newSegment({ name: 'Down', distance: { text: '20', value: 20 }, speedStart: { text: '', value: 2 }, speedEnd: { text: '', value: 2 }, grade: { text: String(-pct), value: -pct } }),
    ]), rounding: 'none' as const });
    const sharp = frameFindings(d, crest(15), true);
    expect(sharp.length).toBeGreaterThan(0);
    expect(sharp[0]!.text).toMatch(/between the axles|ahead of the rear axle|behind the front axle/);
    expect(sharp[0]!.t).toBeGreaterThan(0);
    expect(frameFindings(d, crest(6), true)).toEqual([]);
  }, slow(240000));
});

describe('the Static ride height panel', () => {
  it('names the frame bottom, has the frame offset row and shows the design ride height', () => {
    // (Static markup reads the store's first state: the default car.)
    const h = renderToStaticMarkup(createElement(RideHeightPanel));
    expect(h).toContain('Frame below its lowest mount');
    expect(h).toContain('Frame bottom: the lower arm pivots');
    const design = designRideHeight(buildVehicleProblem(useApp.getState()).problem);
    expect(h).toContain(`Design position: ${design.front.toFixed(1)}`);
  }, slow(60000));
});
