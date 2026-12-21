import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { assembleVehicle, PROFILES, type TestSegmentSpec, type VehicleProblem, type TireForceModel, type SegmentSpec, type TrailerSpec } from '../src/core';
import { rideWorld } from '../src/core/tests/rideWorld';
import { runTest } from '../src/core/tests/run';
import { roadAngles, poseMatrix, bodyQuaternion } from '../src/app/viewport/worldPose';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { slow } from './slow';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const base = (over: Partial<VehicleProblem> = {}): VehicleProblem => ({
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ...over,
} as VehicleProblem);
const S = (distance: number, v0: number, v1: number, path = 'straight', radius = 0, extra: Partial<TestSegmentSpec> = {}) => ({ distance, path, radius, grade: 0, bank: 0, v0, v1, ...extra }) as SegmentSpec;
const toScene = (x: number, y: number, z: number) => new THREE.Vector3(y * 1000, z * 1000, x * 1000);

describe('the swap to the world model (round 11, M3e3)', () => {
  it('runs a test on the world model (towing too, M3f); the old model is gone (M3f2)', () => {
    const segs = [S(20, 12, 12)];
    const run = runTest(base(), { FL: geom }, segs, { onFail: 'report', ride: true });
    expect(run.ride?.frames.every((f) => !!f.world)).toBe(true);
    // Nothing found on a plain straight.
    expect(run.segments.map((s) => s.findings.map((f) => f.check))).toEqual([[]]);
    const trailer: TrailerSpec = { mass: 300, tongueShare: 0.1, hitchHeight: 450, hitchBehindRear: 900, hitchToAxle: 3000, cgHeight: 600, brakeShare: 0 };
    const towed = runTest(base({ trailer }), { FL: geom }, segs, { onFail: 'report', ride: true });
    expect(towed.ride?.frames.every((f) => !!f.world)).toBe(true);
  }, slow(120000));

  it('playback places the body where the world model has it (a graded, banked turn)', () => {
    const p = base();
    const asm = assembleVehicle(p, { FL: geom })!;
    const run = rideWorld(p, asm, [S(10, 12, 12, 'straight', 0, { grade: 0.06 }), S(40, 12, 12, 'left', 30, { grade: 0.06, bank: 0.12 })], { handling: true });
    expect(run.error).toBeUndefined();
    let worst = 0, worstTurn = 0;
    for (const f of run.frames) {
      // The car's group: on the road frame at its pos; inside it the car frame (ground at groundY) and the body at its pose.
      const a = roadAngles(f, f, 0, f.heading)!;
      const group = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-a.grade, a.heading, -a.bank, 'YXZ')).setPosition(toScene(f.pos.x, f.pos.y, f.pos.z));
      const body = poseMatrix(f.ride!.pose).setPosition(0, f.ride!.pose.heave - asm.groundY, 0);
      const M = group.multiply(body);
      const origin = new THREE.Vector3().setFromMatrixPosition(M);
      const want = toScene(...f.world!.p);
      worst = Math.max(worst, origin.distanceTo(want));
      const q = new THREE.Quaternion().setFromRotationMatrix(M);
      worstTurn = Math.max(worstTurn, q.angleTo(bodyQuaternion(f.world!.o)));
      // The road frame turns with the course: its heading near the frame's, banked and graded as the road (in the turn).
      expect(Math.abs(a.heading - f.heading)).toBeLessThan(0.1);
    }
    expect(worst).toBeLessThan(1); // mm
    expect(worstTurn).toBeLessThan(1e-6);
    const last = run.frames[run.frames.length - 1]!;
    const a = roadAngles(last, last, 0, last.heading)!;
    expect(a.grade).toBeCloseTo(0.06, 2);
    expect(a.bank).toBeCloseTo(0.12, 2);
    // The heading counts on through the turn (40 m of a 30 m radius: 1.33 rad), not wrapped.
    expect(last.heading).toBeGreaterThan(1.2);
  }, slow(120000));

  it('holds a segment\'s bumps under single wheels', () => {
    const p = base();
    const asm = assembleVehicle(p, { FL: geom })!;
    // (Its parts set not to break, round 11 M4a: onto a 40 mm block at 36 km/h FL's tire reaches ≈ 5× its static load.)
    const unbroken = { ...PROFILES.default.checks, partOverload: { severity: 'pass' as const } };
    const segs = [S(10, 10, 10, 'straight', 0, { checks: unbroken }), S(30, 10, 10, 'straight', 0, { bumps: { FL: 40, RR: -20 }, checks: unbroken })];
    const world = rideWorld(p, asm, segs, {});
    expect(world.error).toBeUndefined();
    const fw = world.frames[world.frames.length - 1]!;
    expect(fw.groundOffset.FL).toBeCloseTo(40, 0);
    expect(fw.groundOffset.RR).toBeCloseTo(-20, 0);
    expect(fw.groundOffset.FR ?? 0).toBeCloseTo(0, 0);
    // FL up 40, RR down 20: 20 mm of warp, so the FL–RR diagonal carries more.
    const load = fw.ride!.tireLoad, travel = fw.ride!.travel;
    expect(load.FL).toBeGreaterThan(load.FR * 1.1);
    expect(load.FL + load.RR).toBeGreaterThan(1.1 * (load.FR + load.RL));
    expect(travel.FL).toBeGreaterThan(travel.FR);
    // The checks: only the step onto the block lifts a wheel. (The old road-frame model also found a tire overload and a
    // kickback, its tire damper taking the 40 mm step within a 2 ms step; the world tire is damped by its own closing speed.)
    const cs = (r: typeof world) => r.findings.map((f) => f.map((x) => x.check).sort());
    expect(cs(world)).toEqual([[], ['wheelLift']]);
  }, slow(120000));

  it('held exactly, eases across steps in the set speeds (the old model jumped) and ends a stop once the car has stopped', () => {
    const p = base();
    const asm = assembleVehicle(p, { FL: geom })!;
    // 14 m/s, a step down to 7, a step up to 14 again, and a stop at the end.
    const segs = [S(60, 14, 14), S(20, 7, 7), S(40, 14, 14), S(25, 14, 0)];
    const r = rideWorld(p, asm, segs, {});
    expect(r.error).toBeUndefined();
    expect(r.ended).toBeUndefined();
    const at = (i: number) => r.frames.filter((f) => f.segment === i);
    // Braked before the step down to come in at its speed; never above either segment's.
    expect(Math.abs(at(1)[0]!.speed - 7)).toBeLessThan(0.3);
    expect(Math.max(...r.frames.map((f) => f.speed))).toBeLessThan(14.2);
    // Up from the step at what the driven rears can push (0.8 of μ g by their share, not the braking rate): no wheelspin.
    const ax = Math.max(...at(2).map((f) => f.ax));
    expect(ax).toBeGreaterThan(0.2);
    expect(ax).toBeLessThan(0.75);
    expect(r.findings[2]!.some((f) => f.check === 'wheelspin')).toBe(false);
    // The stop: done where the car stopped, within 1 m of the end, not stuck there.
    const last = r.frames[r.frames.length - 1]!;
    expect(last.speed).toBeLessThan(0.1);
    expect(last.segment).toBe(3);
    expect(last.s).toBeGreaterThan(24);
    expect(r.times?.[3]).toBeLessThan(8);
  }, slow(120000));
});
