import { describe, it, expect } from 'vitest';
import { assembleVehicle, DEFAULT_MF, type VehicleProblem, type TireForceModel, type SegmentSpec } from '../src/core';
import type { TrailerSpec } from '../src/core/vehicle/towing';
import { rideWorld } from '../src/core/tests/rideWorld';
import { worldCar, type V3 } from '../src/core/tests/world';
import { surfaceMap, roadZ } from '../src/core/tests/surface';
import * as THREE from 'three';
import { bodyQuaternion, trailerPlacement, trailerParts } from '../src/app/viewport/worldPose';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { slow } from './slow';

// Round 11, M3f: the trailer as a second body of the world model (world.ts), towed by the trailer-sway tests' car.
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
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  tireGrip: DEFAULT_MF,
  ...over,
} as VehicleProblem);
const seg = (path: 'left' | 'right' | 'straight', radius: number, distance: number, v: number, v1 = v): SegmentSpec => ({ distance, v0: v, v1, path, radius, grade: 0, bank: 0 });
const G = 9.80665;
const trailer = (tongueShare: number, mass = 200, brakeShare = 0): TrailerSpec => ({ mass, tongueShare, hitchHeight: 450, hitchBehindRear: 900, hitchToAxle: 3000, cgHeight: 700, brakeShare, yawRadius: 1200 });
const sBend = (v: number) => [seg('straight', 0, 30, v), seg('left', 150, 25, v), seg('right', 150, 25, v), seg('straight', 0, 200, v)];
// The S-bend on the world model, with the old planar sway model's peak sway for it (MATH: Trailer sway; that model is gone, M3f2).
const both = (tau: number, v: number) => {
  const p = base({ trailer: trailer(tau) });
  const asm = assembleVehicle(p, { FL: geom })!;
  return { world: rideWorld(p, asm, sBend(v), { handling: true }), old: { metrics: { maxSway: v === 15 ? 1.41 : 4.52 } } };
};
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const IDS = ['FL', 'FR', 'RL', 'RR'] as const;

describe('the trailer on the world model (round 11, M3f)', () => {
  it('at rest: the tongue weight on the hitch, the rest on its tires; it stays put', () => {
    const p = base({ trailer: trailer(0.12) });
    const asm = assembleVehicle(p, { FL: geom })!;
    const car = worldCar(p, asm, surfaceMap([seg('straight', 0, 50, 0)]));
    const st = car.place(10);
    let e = car.evaluate(st, {});
    for (let k = 0; k < 500; k++) e = car.step(st, 0.002, {});
    expect(-e.trailer!.force[2] / (0.12 * 200 * G)).toBeCloseTo(1, 1);
    for (const t of e.trailer!.tires) expect(t.load / (0.88 * 200 * G / 2)).toBeCloseTo(1, 1);
    // The car's tires carry the car and the tongue (the steady solve's loads, which count it).
    const sum = IDS.reduce((a, id) => a + e.tires[id].load, 0);
    expect(Math.abs(sum / (car.totalMass * G + 0.12 * 200 * G) - 1)).toBeLessThan(0.01);
    for (const id of IDS) expect(Math.abs(e.tires[id].load / car.staticLoad[id] - 1)).toBeLessThan(0.02);
    expect(Math.hypot(...st.v)).toBeLessThan(1e-3);
    expect(Math.hypot(...st.trailer!.w)).toBeLessThan(1e-3);
  });

  it('coasting with no drive, its motion, height and tire springs keep the energy but what the dampers take', () => {
    const p = base({ trailer: trailer(0.12) });
    const asm = assembleVehicle(p, { FL: geom })!;
    const car = worldCar(p, asm, surfaceMap([seg('straight', 0, 300, 10)]));
    const st = car.place(30);
    st.v = [10, 0, 0]; st.p[2] += 0.03; st.w = [0, 0.05, 0.1];
    const E0 = car.energy(st);
    let diss = 0;
    for (let k = 0; k < 1000; k++) diss += car.step(st, 0.001).diss * 0.001;
    expect(Math.abs(car.energy(st) + diss - E0)).toBeLessThan(1);
    expect(diss).toBeGreaterThan(10);
  });

  it('the S-bend: a well-loaded trailer sways a little and settles (as the old sway model); less tongue or more speed sways more', () => {
    const a = both(0.12, 15);
    expect(a.world.metrics.maxSway!).toBeLessThan(2.5);
    expect(Math.abs(a.world.metrics.maxSway! / a.old.metrics.maxSway! - 1)).toBeLessThan(0.15);
    expect(Math.abs(a.world.frames.at(-1)!.handling!.trailer!.articulation)).toBeLessThan(0.1);
    expect(a.world.findings.flat().filter((f) => f.check === 'trailerSway')).toEqual([]);
    const b = both(0.12, 22);
    expect(Math.abs(b.world.metrics.maxSway! / b.old.metrics.maxSway! - 1)).toBeLessThan(0.15);
    expect(b.world.metrics.maxSway!).toBeGreaterThan(a.world.metrics.maxSway!);
    const light = rideWorld(base({ trailer: trailer(0.02) }), assembleVehicle(base({ trailer: trailer(0.02) }), { FL: geom })!, sBend(22), { handling: true });
    expect(light.metrics.maxSway!).toBeGreaterThan(b.world.metrics.maxSway!);
    expect(light.findings.flat().some((f) => f.check === 'trailerSway')).toBe(true);
  }, slow(240000));

  it('a light tongue at speed jackknifes', () => {
    const p = base({ trailer: trailer(-0.05) });
    const bad = rideWorld(p, assembleVehicle(p, { FL: geom })!, sBend(25), { handling: true });
    expect(bad.findings.flat().some((f) => f.check === 'trailerSway')).toBe(true);
    expect(bad.frames.some((f) => Math.abs(f.handling!.trailer!.articulation) > 30)).toBe(true);
  }, slow(240000));

  it('in a long slow turn the trailer sits at the kinematic articulation', () => {
    const R = 40, k = 1 / R;
    const p = base({ trailer: trailer(0.12) });
    const r = rideWorld(p, assembleVehicle(p, { FL: geom })!, [seg('straight', 0, 10, 4.5), seg('left', R, 80, 4.5)], { handling: true });
    const c = 0.9, L = 3;
    const want = (-Math.asin((L * k) / Math.hypot(1, c * k)) - Math.atan(c * k)) * 180 / Math.PI;
    const got = r.frames.at(-1)!.handling!.trailer!.articulation;
    expect(Math.abs(got - want) / Math.abs(want)).toBeLessThan(0.1);
  }, slow(240000));

  it('braking: without trailer brakes the trailer pushes the car; with them taking its share it doesn\'t', () => {
    const push = (brakeShare: number) => {
      const p = base({ trailer: trailer(0.12, 200, brakeShare) });
      const asm = assembleVehicle(p, { FL: geom })!;
      const car = worldCar(p, asm, surfaceMap([seg('straight', 0, 300, 15)]));
      const st = car.place(30);
      st.v = [15, 0, 0];
      // 3 m/s² for car and trailer: the car's brakes (60 / 40) its own share, the trailer's its share.
      const a = 3, mt = 200, Fc = (car.totalMass + mt * (1 - brakeShare)) * a;
      const drive = { brake: { FL: 0.3 * Fc, FR: 0.3 * Fc, RL: 0.2 * Fc, RR: 0.2 * Fc }, trailerBrake: brakeShare * mt * a };
      let e = car.evaluate(st, drive);
      for (let k = 0; k < 250; k++) e = car.step(st, 0.002, drive);
      const fwd: V3 = [1, 0, 0];
      return { push: dot(e.trailer!.force, fwd), decel: -st.v[0] + 15 };
    };
    const none = push(0), all = push(1);
    // Pushed by about m_t a (600 N); with its own brakes, near nothing.
    expect(none.push).toBeGreaterThan(450);
    expect(none.push).toBeLessThan(750);
    expect(Math.abs(all.push)).toBeLessThan(100);
  }, slow(120000));
  it('drawn in 3D: every frame carries it, the drawn wheels stand on the road, the ball stays on the car', () => {
    const p = base({ trailer: trailer(0.12) });
    const segs = [seg('straight', 0, 15, 8), seg('left', 30, 20, 8)];
    const r = rideWorld(p, assembleVehicle(p, { FL: geom })!, segs, { handling: true });
    const map = surfaceMap(segs);
    expect(r.frames.length).toBeGreaterThan(20);
    expect(r.frames.every((f) => f.world?.trailer)).toBe(true);
    const size = r.frames[0]!.world!.trailer!.size;
    expect(size.length).toBeCloseTo(3, 6);
    expect(size.hitchHeight).toBeCloseTo(0.45, 6);
    expect(size.cgUp).toBeCloseTo(0.25, 6);
    const wheels = trailerParts(size).filter((x) => x.kind === 'wheel');
    expect(wheels.length).toBe(2);
    const fromScene = (v: THREE.Vector3): V3 => [v.z / 1000, v.x / 1000, v.y / 1000];
    let ball0: THREE.Vector3 | null = null;
    for (const [i, f] of r.frames.entries()) {
      const g = r.frames[Math.min(i + 1, r.frames.length - 1)]!;
      const at = trailerPlacement(f, g, 0.5)!;
      // The wheels' bottoms (their centers less their radius, along the trailer's up) on the road, within 15 mm.
      for (const w of wheels) {
        if (w.kind !== 'wheel') continue;
        const bottom = new THREE.Vector3(w.at[0] * 1000, (w.at[1] - w.radius) * 1000, w.at[2] * 1000).applyQuaternion(at.turn).add(at.pos);
        const q = fromScene(bottom);
        expect(Math.abs(q[2] - roadZ(map, q[0], q[1]).z)).toBeLessThan(0.015);
      }
      // The ball in the car's frame doesn't move (it is the car's hitch point).
      const tr = f.world!.trailer!, wp = f.world!.p;
      const ball = new THREE.Vector3(tr.hitch[1] - wp[1], tr.hitch[2] - wp[2], tr.hitch[0] - wp[0]).applyQuaternion(bodyQuaternion(f.world!.o).invert());
      ball0 ??= ball;
      expect(ball.distanceTo(ball0)).toBeLessThan(1e-6);
    }
    // In the turn the trailer is turned from the car (it follows, inside).
    const last = r.frames.at(-1)!;
    const art = trailerPlacement(last, last, 0)!;
    expect(art.turn.angleTo(art.car)).toBeGreaterThan(0.05);
  }, slow(240000));
});
