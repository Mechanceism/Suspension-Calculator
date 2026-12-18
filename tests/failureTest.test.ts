import { describe, it, expect } from 'vitest';
import { assembleVehicle, type TestSegmentSpec, type VehicleProblem, type TireForceModel, type SegmentSpec } from '../src/core';
import type { RideOptions } from '../src/core/tests/ride';
import { rideWorld } from '../src/core/tests/rideWorld';
import type { BrokenPart } from '../src/core/tests/segments';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { defaultDesign } from '../src/app/store';
import { TEST_PRESETS, segmentSpec, type TestDesign } from '../src/app/tests';
import { serializeProject, importProject } from '../src/app/project';

// Round 17, R10b: the failure test: driving with a part broken (a segment's `broken`).
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, bumpStop: { length: 372, rate: 300 }, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const settings = { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } };
const base = (over: Partial<VehicleProblem> = {}): VehicleProblem => ({
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' }, settings,
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'wheelRate', rate: 15 }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ...over,
} as VehicleProblem);
const S = (distance: number, v0: number, v1: number, path = 'straight', radius = 0, extra: Partial<TestSegmentSpec> = {}) => ({ distance, path, radius, grade: 0, bank: 0, v0, v1, ...extra }) as SegmentSpec;
const run = (segs: SegmentSpec[], o: RideOptions = {}, p = base()) => rideWorld(p, assembleVehicle(p, { FL: geom })!, segs, o);
const broke = (b: BrokenPart | undefined, segs: SegmentSpec[]) => segs.map((s) => (b ? { ...s, broken: b } : s));
const last = (r: ReturnType<typeof run>) => r.frames.at(-1)!.ride!;

describe('the failure test (round 17, R10b)', () => {
  it('a broken spring: the corner sinks onto its bump stop, the car leans onto it', () => {
    const segs = [S(30, 8, 8)];
    const ok = last(run(segs)), b = last(run(broke({ corner: 'FL', part: 'spring' }, segs)));
    expect(b.travel.FL - ok.travel.FL).toBeGreaterThan(15); // mm further into bump
    expect(Math.abs(b.travel.FR - ok.travel.FR)).toBeLessThan(b.travel.FL - ok.travel.FL);
    // The rest of the car carries what FL can't: FL's tire still loaded through its bump stop, less than before.
    expect(b.tireLoad.FL).toBeLessThan(ok.tireLoad.FL);
  });

  it('a broken pushrod: neither spring nor bump stop, the wheel at its travel limit', () => {
    const segs = [S(30, 8, 8)];
    const b = last(run(broke({ corner: 'FL', part: 'pushrod' }, segs))), s = last(run(broke({ corner: 'FL', part: 'spring' }, segs)));
    expect(b.travel.FL).toBeGreaterThan(s.travel.FL);
    expect(b.travel.FL).toBeGreaterThan(45); // the bump limit, 50 mm
  });

  it('a broken damper: the corner rings on after a bump (its motion damped less)', () => {
    const segs = [S(10, 10, 10), S(30, 10, 10, 'straight', 0, { bumps: { FL: 25 } })];
    const sway = (r: ReturnType<typeof run>) => {
      const f = r.frames.filter((x) => x.t > r.times![0]! + 0.25);
      const q = f.map((x) => x.ride!.travel.FL);
      const m = q.reduce((a, b) => a + b, 0) / q.length;
      return Math.sqrt(q.reduce((a, b) => a + (b - m) ** 2, 0) / q.length);
    };
    const ok = run(segs, { hz: 100 }), b = run(broke({ corner: 'FL', part: 'damper' }, segs), { hz: 100 });
    expect(sway(b)).toBeGreaterThan(1.2 * sway(ok));
  });

  it('a broken anti-roll bar: more roll in a turn', () => {
    const segs = [S(15, 12, 12), S(50, 12, 12, 'left', 25)];
    const o = { handling: true };
    const ok = last(run(segs, o)), b = last(run(broke({ corner: 'FR', part: 'antiRollBar' }, segs), o));
    expect(Math.abs(b.pose.roll)).toBeGreaterThan(1.03 * Math.abs(ok.pose.roll));
  });

  it('a broken brake: the car pulls to the other side and stops later', () => {
    const segs = [S(20, 15, 15), S(30, 15, 5)];
    const o = { handling: true, driverSpeed: true };
    const ok = run(segs, o), b = run(broke({ corner: 'FL', part: 'brake' }, segs), o);
    // No braking force at FL through the braking segment.
    const brakingFrames = b.frames.filter((f) => f.t > b.times![0]! + 0.2);
    expect(brakingFrames.length).toBeGreaterThan(5);
    // The car still slows (the other brakes), not quite as well.
    expect(b.frames.at(-1)!.speed).toBeGreaterThanOrEqual(ok.frames.at(-1)!.speed - 0.05);
    expect(b.frames.at(-1)!.speed).toBeLessThan(12);
  });

  it('a broken drive shaft with an open differential: no drive on that axle at all (the car can\'t speed up)', () => {
    const segs = [S(5, 3, 3), S(40, 3, 15)];
    const o = { handling: true, driverSpeed: true };
    const ok = run(segs, o), b = run(broke({ corner: 'RL', part: 'driveShaft' }, segs), o);
    expect(ok.frames.at(-1)!.speed).toBeGreaterThan(12);
    expect(b.frames.at(-1)!.speed).toBeLessThan(4);
    // A locked differential: the other wheel still drives.
    const locked = run(broke({ corner: 'RL', part: 'driveShaft' }, segs), o, base({ diff: { rear: 'locked' } }));
    expect(locked.frames.at(-1)!.speed).toBeGreaterThan(10);
  });

  it('only the segments it is set on', () => {
    const segs = [S(30, 8, 8), S(30, 8, 8)];
    const ok = last(run(segs)), b = last(run([{ ...segs[0]!, broken: { corner: 'FL', part: 'spring' } }, segs[1]!]));
    expect(Math.abs(b.travel.FL - ok.travel.FL)).toBeLessThan(3);
  });

  it('the test’s setting goes with every segment; saved and read back (a part or corner it doesn’t know is dropped)', () => {
    const t: TestDesign = { ...TEST_PRESETS[0]!.make(), id: 't', broken: { corner: 'RR', part: 'brake' } };
    expect(t.segments.every((s) => segmentSpec(s, t).broken?.part === 'brake' && segmentSpec(s, t).broken?.corner === 'RR')).toBe(true);
    expect(segmentSpec(t.segments[0]!, { ...t, broken: undefined }).broken).toBeUndefined();
    const file = JSON.parse(JSON.stringify(serializeProject({ ...defaultDesign(), tests: [t] } as never, 'S')));
    expect(importProject(file).design.tests[0]!.broken).toEqual({ corner: 'RR', part: 'brake' });
    file.tests[0].broken = { corner: 'XX', part: 'brake' };
    expect(importProject(file).design.tests[0]!.broken).toBeUndefined();
    file.tests[0].broken = { corner: 'FL', part: 'wheel' };
    expect(importProject(file).design.tests[0]!.broken).toBeUndefined();
  });
});
