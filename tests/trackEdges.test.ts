/**
 * Round 13, O2: one check against the track's edges — Off the line is the car's edges within the track's width (the
 * course type or the segment's, else the Off the line lane); Off course once the whole car is past the track's edge;
 * in an optimize run the lane is a share of the car as the run started.
 */
import { describe, it, expect } from 'vitest';
import { rideRun, DEFAULT_MF, type VehicleProblem, type TireForceModel, type SegmentSpec } from '../src/core';
import { classifyState, PROFILES, trackOf } from '../src/core/tests/checks';
import { offCourseLimit } from '../src/core/tests/ride';
import { carWidthOf } from '../src/core/tests/rideWorld';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

const facts = (pathError: number, h: Record<string, number> = {}) => ({ result: null, lateralG: 0, rolloverG: 9, weight: 3000, brakeForce: 0, requiredG: 0, availableG: 1, handling: { pathError, sideslip: 0, atLock: false, carWidth: 1.4, ...h } });
const finding = (e: number, h: Record<string, number> = {}) => classifyState(facts(e, h) as never, PROFILES.default.checks).find((f) => f.check === 'pathError');

describe('Off the line: the car’s edges within the track', () => {
  it('no track width: the lane as before (200 %: half the car’s width either side)', () => {
    expect(trackOf(undefined, 2, 1.4)).toBeCloseTo(2.8, 9);
    expect(finding(0.69)).toBeUndefined();
    expect(finding(0.71)?.text).toMatch(/allowed 0\.70 m: a lane 200 % of the car's width\)/);
  });
  it('a track width: (track − car width) / 2 either side', () => {
    expect(trackOf(3.5, 2, 1.4)).toBe(3.5);
    expect(finding(1.04, { trackWidth: 3.5 })).toBeUndefined();
    expect(finding(-1.06, { trackWidth: 3.5 })?.text).toMatch(/1\.06 m off the line \(right of the path; allowed 1\.05 m: the car's edges within the track, 3\.50 m wide\)/);
    // A wider car has less room on the same track.
    expect(finding(0.9, { trackWidth: 3.5, carWidth: 1.8 })).toBeDefined();
  });
  it('a car wider than the track fails wherever it is', () => {
    expect(finding(0, { trackWidth: 1.2 })?.text).toMatch(/The car \(1\.40 m wide over its tires\) is wider than the track \(1\.20 m\)/);
  });
  it('in an optimize run the lane is a share of the car as the run started', () => {
    // Started 1.4 m wide, now 1.6 m: the lane stays 2.8 m, so 0.6 m either side (was 0.8 m with the lane growing).
    expect(trackOf(undefined, 2, 1.6, 1.4)).toBeCloseTo(2.8, 9);
    expect(finding(0.59, { carWidth: 1.6, laneCarWidth: 1.4 })).toBeUndefined();
    expect(finding(0.61, { carWidth: 1.6, laneCarWidth: 1.4 })?.text).toMatch(/a lane 200 % of the car's width as the optimizing began \(2\.80 m\)/);
    // The same car as at the start reads as before.
    expect(finding(0.71, { laneCarWidth: 1.4 })?.text).toMatch(/a lane 200 % of the car's width\)/);
    // A track width set by the test isn't affected.
    expect(finding(1.04, { trackWidth: 3.5, laneCarWidth: 1.0 })).toBeUndefined();
  });
});

describe('Off course from the track’s edge', () => {
  it('with a track width: the whole car past its edge; without: as before', () => {
    expect(offCourseLimit(1.4, 2, 3.5)).toBeCloseTo(2.45, 9);
    expect(offCourseLimit(1.4, 2, 12)).toBeCloseTo(6.7, 9);
    expect(offCourseLimit(1.5, 2)).toBeCloseTo(3, 9);
    expect(offCourseLimit(1.5, 3)).toBeCloseTo(3, 9);
    // In an optimize run, from the starting car's lane (here at least twice the car's width still).
    expect(offCourseLimit(1.6, 2, undefined, 1.4)).toBeCloseTo(3.2, 9);
    expect(offCourseLimit(1.6, 5, undefined, 1.4)).toBeCloseTo((5 * 1.4 - 1.6) / 2 + 1.6, 9);
  });
});

// A run (the offCourse test's car): the track's width reaches the check over time.
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const car: VehicleProblem = {
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  tireGrip: DEFAULT_MF,
};
const straight = (over: Partial<SegmentSpec> = {}): SegmentSpec => ({ distance: 15, v0: 8, v1: 8, path: 'straight', radius: 0, grade: 0, bank: 0, ...over });

describe('over time', () => {
  it('the car’s width as a run measures it', () => {
    const w = carWidthOf(car)!;
    expect(w).toBeGreaterThan(1);
    expect(w).toBeLessThan(2);
  });
  it('a segment narrower than the car fails Off the line; the next one, with no width, doesn’t', () => {
    const w = carWidthOf(car)!;
    const r = rideRun(car, { FL: geom }, [straight({ trackWidth: w - 0.2 }), straight()], { handling: true });
    expect(r.findings[0]!.find((f) => f.check === 'pathError')?.text).toMatch(/wider than the track/);
    expect(r.findings[1]!.find((f) => f.check === 'pathError')).toBeUndefined();
  });
  it('an optimize run’s lane from a narrower starting car: this car no longer fits it', () => {
    const w = carWidthOf(car)!;
    // A lane of 200 % of a car under half as wide is narrower than this car.
    const r = rideRun(car, { FL: geom }, [straight()], { handling: true, laneCarWidth: w * 0.45 });
    expect(r.findings[0]!.find((f) => f.check === 'pathError')?.text).toMatch(/wider than the track/);
    const same = rideRun(car, { FL: geom }, [straight()], { handling: true, laneCarWidth: w });
    expect(same.findings[0]!.find((f) => f.check === 'pathError')).toBeUndefined();
  });
});
