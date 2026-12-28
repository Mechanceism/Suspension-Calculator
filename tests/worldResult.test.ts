import { describe, it, expect } from 'vitest';
import { assembleVehicle, type VehicleProblem, type TireForceModel } from '../src/core';
import { worldCar, type WorldState, type WorldDrive, type WorldEval } from '../src/core/tests/world';
import { vehicleInputOf } from '../src/core/optimize/vehicle';
import { solveVehicle, type VehicleResult } from '../src/core/vehicle/vehicle';
import { surfaceMap, type SurfaceSegment } from '../src/core/tests/surface';
import type { AeroModel } from '../src/core/vehicle/aero';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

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
  ...over,
});
const flat: SurfaceSegment[] = [{ distance: 400, path: 'straight', radius: 0, grade: 0, bank: 0 }];
const IDS = ['FL', 'FR', 'RL', 'RR'] as const;
const asmOf = (p: VehicleProblem) => assembleVehicle(p, { FL: geom })!;
const car = (p: VehicleProblem, segs = flat) => worldCar(p, asmOf(p), surfaceMap(segs));
const g = 9.80665;
const NONE: WorldDrive = {};
const speedOf = (c: ReturnType<typeof car>, st: WorldState) => Math.hypot(...c.centerOfMass(st).v);
const air = (m: Partial<AeroModel>): VehicleProblem['aero'] => ({ model: { name: 'test', CdA: 0, ClAf: 0, ClAr: 0, rideHeightRef: 'absolute', dragHeight: 0, ...m }, rho: 1.2 });

/** The read-back against a steady solve: pose, and each corner's travel, load, spring, camber, contact and wheel center. */
function same(r: VehicleResult, s: VehicleResult, tol = { mm: 0.3, load: 0.005, rad: 2e-4 }) {
  expect(Math.abs(r.pose.heave - s.pose.heave)).toBeLessThan(tol.mm);
  expect(Math.abs(r.pose.roll - s.pose.roll)).toBeLessThan(tol.rad);
  expect(Math.abs(r.pose.pitch - s.pose.pitch)).toBeLessThan(tol.rad);
  for (const id of IDS) {
    const a = r.corners[id], b = s.corners[id];
    expect(Math.abs(a.travel - b.travel)).toBeLessThan(tol.mm);
    expect(Math.abs(a.tireLoad / b.tireLoad - 1)).toBeLessThan(tol.load);
    expect(Math.abs(a.springForce / b.springForce - 1)).toBeLessThan(tol.load);
    expect(Math.abs(a.springLength - b.springLength)).toBeLessThan(tol.mm);
    expect(Math.abs(a.inclination - b.inclination)).toBeLessThan(tol.rad * 5);
    for (const k of ['x', 'y', 'z'] as const) {
      expect(Math.abs(a.wheelCenter[k] - b.wheelCenter[k])).toBeLessThan(tol.mm * 2);
      expect(Math.abs(a.contact[k] - b.contact[k])).toBeLessThan(tol.mm * 5);
    }
    expect(a.status).toBe(b.status);
    expect(a.onBumpStop).toBe(b.onBumpStop);
  }
}

describe('the world state as the checks see it (round 11, M3e1)', () => {
  it('at rest, wherever the car stands on the course, it reads back as the steady solve', () => {
    for (const [segs, at] of [[flat, 10], [[{ distance: 40, path: 'left', radius: 20, grade: 0, bank: 0 }, ...flat] as SurfaceSegment[], 70]] as const) {
      const c = car(base(), segs as SurfaceSegment[]);
      const st = c.place(at);
      let e: WorldEval = c.evaluate(st, NONE);
      for (let n = 0; n < 500; n++) e = c.step(st, 0.002, NONE);
      const r = c.result(st, e);
      same(r, c.steady);
      expect(r.grip!.passed).toBe(true);
      for (const id of IDS) expect(r.grip!.corners[id].state).toBe('grip');
    }
  });

  it('in a steady turn it reads back as the steady solve at that lateral acceleration (pose, travels, loads, side forces, grip)', () => {
    const p = base();
    const c = car(p);
    const st = c.place(10);
    const u0 = 12, delta = 0.03;
    st.v = [u0, 0, 0];
    const drive = (s: WorldState): WorldDrive => {
      const f = 0.5 * c.totalMass * 2 * (u0 - speedOf(c, s));
      return { steer: { FL: delta, FR: delta }, drive: { RL: f, RR: f } };
    };
    let e = c.evaluate(st, drive(st));
    for (let n = 0; n < 3000; n++) e = c.step(st, 0.002, drive(st));
    const ay = speedOf(c, st) * st.w[2];
    const r = c.result(st, e);
    const turn = solveVehicle({ ...vehicleInputOf(p, asmOf(p), { lateralG: ay / g, brakingG: 0, accelG: 0 }) });
    expect(ay / g).toBeGreaterThan(0.25);
    same(r, turn, { mm: 0.3, load: 0.005, rad: 2e-4 });
    // The side forces: the sum is the steady solve's; each tire's by its own slip (the steady solve shares them by load).
    const sum = (x: VehicleResult) => IDS.reduce((a, id) => a + x.corners[id].lateralForce, 0);
    expect(Math.abs(sum(r) / sum(turn) - 1)).toBeLessThan(0.005);
    for (const id of IDS) expect(Math.abs(r.corners[id].lateralForce / turn.corners[id].lateralForce - 1)).toBeLessThan(0.06);
    expect(Math.abs(r.grip!.axles.front - turn.grip!.axles.front)).toBeLessThan(0.01);
    expect(Math.abs(r.grip!.axles.rear - turn.grip!.axles.rear)).toBeLessThan(0.01);
    for (const id of IDS) {
      expect(Math.abs(r.grip!.corners[id].utilization - turn.grip!.corners[id].utilization)).toBeLessThan(0.02);
      expect(Math.abs(r.grip!.corners[id].slipAngle - turn.grip!.corners[id].slipAngle)).toBeLessThan(0.05);
    }
    expect(r.grip!.passed).toBe(true);
  });

  it('drag and rolling resistance slow a coasting car as the old model\'s forces did (½ρCdA u² + crr m g)', () => {
    const CdA = 0.9, crr = 0.015;
    const c = car(base({ aero: air({ CdA, dragHeight: 400 }), rollingResistance: crr }));
    const st = c.place(10);
    st.v = [30, 0, 0];
    for (let n = 0; n < 50; n++) c.step(st, 0.002, NONE);
    let u = speedOf(c, st);
    const m = c.totalMass;
    for (let n = 0; n < 2000; n++) {
      const e = c.step(st, 0.002, NONE);
      u += -0.002 * (0.5 * 1.2 * CdA * u * u + crr * m * g) / m;
      if (n % 500 === 0) expect(e.aero!.drag / (0.5 * 1.2 * CdA * speedOf(c, st) ** 2)).toBeCloseTo(1, 3);
    }
    expect(speedOf(c, st) / u).toBeCloseTo(1, 3);
    // Without the air or rolling resistance, nothing slows it.
    const c0 = car(base());
    const s0 = c0.place(10);
    s0.v = [30, 0, 0];
    for (let n = 0; n < 50; n++) c0.step(s0, 0.002, NONE);
    const u0 = speedOf(c0, s0);
    for (let n = 0; n < 1000; n++) c0.step(s0, 0.002, NONE);
    expect(Math.abs(speedOf(c0, s0) - u0)).toBeLessThan(0.02);
  });

  it('downforce at each axle loads its tires and lowers the body by its ride height', () => {
    const ClAf = -0.6, ClAr = -0.9;
    const p = base({ aero: air({ CdA: 0.9, ClAf, ClAr }) });
    const c = car(p);
    const st = c.place(10);
    const u0 = 30;
    st.v = [u0, 0, 0];
    const drive = (s: WorldState): WorldDrive => {
      const f = 0.5 * (0.5 * 1.2 * 0.9 * u0 * u0 + c.totalMass * 2 * (u0 - speedOf(c, s)));
      return { drive: { RL: f, RR: f } };
    };
    let e = c.evaluate(st, drive(st));
    for (let n = 0; n < 1500; n++) e = c.step(st, 0.002, drive(st));
    const r = c.result(st, e);
    const q = 0.5 * 1.2 * speedOf(c, st) ** 2;
    expect(e.aero!.liftF / (q * ClAf)).toBeCloseTo(1, 3);
    expect(e.aero!.liftR / (q * ClAr)).toBeCloseTo(1, 3);
    expect(r.aero!.liftF).toBe(e.aero!.liftF);
    // The drag at the ground (its height 0) and the drive there: no pitch from them, the downforce straight onto each axle.
    const axle = (x: VehicleResult, a: 'FL' | 'RL', b: 'FR' | 'RR') => x.corners[a].tireLoad + x.corners[b].tireLoad;
    expect((axle(r, 'FL', 'FR') - axle(c.steady, 'FL', 'FR')) / -e.aero!.liftF).toBeCloseTo(1, 1);
    expect((axle(r, 'RL', 'RR') - axle(c.steady, 'RL', 'RR')) / -e.aero!.liftR).toBeCloseTo(1, 1);
    // The steady solve with the same aero at that speed: the same pose and loads.
    const asm = asmOf(p);
    const fast = solveVehicle({ ...vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 }), aero: { model: p.aero!.model, rho: 1.2, speed: speedOf(c, st) } });
    expect(r.pose.heave).toBeLessThan(c.steady.pose.heave - 2);
    expect(Math.abs(r.pose.heave - fast.pose.heave)).toBeLessThan(0.5);
    for (const id of IDS) expect(Math.abs(r.corners[id].tireLoad / fast.corners[id].tireLoad - 1)).toBeLessThan(0.02);
  });

  it('the side force pushes against the sideslip behind the CG: it turns the nose into the motion', () => {
    const cA = car(base({ aero: air({ CsA: 0.05, sideCp: 1200 }) })), cB = car(base());
    const yawAcc = (c: ReturnType<typeof car>) => {
      const st = c.place(10);
      st.v = [20, 2, 0];
      return c.evaluate(st, NONE);
    };
    const a = yawAcc(cA), b = yawAcc(cB);
    expect(a.aero!.side).toBeLessThan(0);
    expect(a.aero!.side / (-0.5 * 1.2 * Math.hypot(20, 2) ** 2 * 0.05 * Math.atan2(2, 20) * 180 / Math.PI)).toBeCloseTo(1, 3);
    expect(a.acc[5]! - b.acc[5]!).toBeGreaterThan(0);
    expect(a.acc[1]! - b.acc[1]!).toBeLessThan(0);
  });

  it('the grip read back: braking past the grip, ABS holds each tire at its limit; without it, they lock', () => {
    for (const abs of [true, false]) {
      const b = base();
      const c = car(abs ? b : { ...b, settings: Object.fromEntries(Object.entries(b.settings).map(([id, x]) => [id, { ...x, abs: false }])) as VehicleProblem['settings'] });
      const st = c.place(10);
      st.v = [20, 0, 0];
      const brake = { FL: 5000, FR: 5000, RL: 5000, RR: 5000 };
      let e = c.evaluate(st, { brake });
      for (let n = 0; n < 150; n++) e = c.step(st, 0.002, { brake });
      const r = c.result(st, e);
      for (const id of IDS) {
        // The brake asked (its stick deflection at its hold, rolling: the brake's whole force).
        expect(Math.abs(r.corners[id].brakeForce / -5000 - 1)).toBeLessThan(0.01);
        expect(r.corners[id].driveForce).toBe(0);
        expect(r.grip!.corners[id].state).toBe(abs ? 'abs-limit' : 'locked');
      }
      expect(r.grip!.passed).toBe(false);
    }
  });
});
