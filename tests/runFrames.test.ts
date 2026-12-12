import { describe, it, expect } from 'vitest';
import { runTest, playbackFrames, type SegmentSpec, type VehicleProblem, type TireForceModel } from '../src/core';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

// Round 10, L3: Run = Play — a run asked for frames records the playback, driven as the run judged the test.
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12 };
const p: VehicleProblem = {
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
};
const geoms = { FL: geom };
const R = 20;

describe('Run = Play (round 10, L3)', () => {
  it('records the state-to-state frames only when asked, the same the playback would work out', () => {
    const segs: SegmentSpec[] = [
      { distance: 20, v0: 0, v1: 10, path: 'straight', radius: 0, grade: 0, bank: 0 },
      { distance: (Math.PI * R) / 2, v0: 10, v1: 10, path: 'left', radius: R, grade: 0, bank: 0 },
    ];
    expect(runTest(p, geoms, segs, { onFail: 'report' }).frames).toBeUndefined();
    const run = runTest(p, geoms, segs, { onFail: 'report', frames: true });
    expect(run.frames!.length).toBeGreaterThan(65);
    expect(run.frames).toEqual(playbackFrames(p, geoms, segs));
    // Each frame carries the tire loads (the load colours).
    const f = run.frames![run.frames!.length - 1]!;
    expect(f.tireLoad!.FR).toBeGreaterThan(f.tireLoad!.FL); // left turn: the right side is loaded
  });

  it('with Driver lifts, the frames are driven at the speed that passed', () => {
    // A quarter turn at 25 m/s on a 20 m radius (≈ 3 g) fails; the driver lifts to its speed limit.
    const segs: SegmentSpec[] = [{ distance: (Math.PI * R) / 2, v0: 25, v1: 25, path: 'left', radius: R, grade: 0, bank: 0 }];
    const run = runTest(p, geoms, segs, { onFail: 'lift', frames: true });
    const k = run.segments[0]!.speedLimit!;
    expect(k).toBeGreaterThan(0);
    expect(k).toBeLessThan(1);
    expect(run.frames!.every((fr) => Math.abs(fr.speed - 25 * k) < 1e-6)).toBe(true);
  });
});
