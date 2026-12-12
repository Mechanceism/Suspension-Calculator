import { describe, it, expect } from 'vitest';
import { assembleVehicle, type VehicleProblem, type TireForceModel } from '../src/core';
import { worldCar, peaksTable, type WorldState, type WorldDrive } from '../src/core/tests/world';
import { mfPeaks, DEFAULT_MF } from '../src/core/tire/magicFormula';
import { vehicleInputOf } from '../src/core/optimize/vehicle';
import { solveVehicle, tirePressure } from '../src/core/vehicle/vehicle';
import { handlingCar, handlingForces, type HandlingState, type TireNow } from '../src/core/tests/handling';
import { surfaceMap, type SurfaceSegment } from '../src/core/tests/surface';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = (bump = 1500, rebound = 2500) => ({ geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump, rebound } });
const base = (over: Partial<VehicleProblem> = {}, d = des()): VehicleProblem => ({
  designs: { FL: d }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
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
const clone = (s: WorldState): WorldState => JSON.parse(JSON.stringify(s));

const g = 9.80665;
const NONE: WorldDrive = {};
/** Speed over the ground of the whole car, m/s. */
const speedOf = (c: ReturnType<typeof car>, st: WorldState) => Math.hypot(...c.centerOfMass(st).v);

describe('the tires along the road in the world frame (round 11, M3c)', () => {
  it('at rest the tires feel nothing along the road, and their camber is the steady solve\'s', () => {
    const p = base();
    const c = car(p);
    const st = c.place(10);
    let e = c.evaluate(st, NONE);
    IDS.forEach((id) => {
      const s = c.steady.corners[id];
      expect(e.tires[id].gamma).toBeCloseTo(s.inclination * (id.endsWith('L') ? 1 : -1), 4);
    });
    for (let n = 0; n < 500; n++) e = c.step(st, 0.002, NONE);
    for (const id of IDS) expect(Math.hypot(e.tires[id].fx, e.tires[id].fy)).toBeLessThan(1);
    expect(Math.hypot(st.v[0], st.v[1])).toBeLessThan(1e-4);
  });

  it('parked on a 10 % grade with the brakes on, it stays put; without them it rolls away at g sin γ', () => {
    const slope = [{ distance: 60, path: 'straight', radius: 0, grade: 0.1, bank: 0 }] as SurfaceSegment[];
    const c = car(base(), slope);
    const brake = { FL: 400, FR: 400, RL: 400, RR: 400 };
    const st = c.place(10);
    const p0 = c.centerOfMass(st).p;
    // The first second: the brakes' hold (a stiff spring, ≈ 1 mm under the slope's pull) and the body settle.
    for (let n = 0; n < 500; n++) c.step(st, 0.002, { brake });
    const p1 = c.centerOfMass(st).p;
    expect(Math.hypot(p1[0] - p0[0], p1[1] - p0[1])).toBeLessThan(3e-3);
    // Then it doesn't creep.
    for (let n = 0; n < 1000; n++) c.step(st, 0.002, { brake });
    const p2 = c.centerOfMass(st).p;
    expect(Math.hypot(p2[0] - p1[0], p2[1] - p1[1])).toBeLessThan(1e-5);
    expect(speedOf(c, st)).toBeLessThan(1e-4);
    // Brakes off: it rolls.
    const s2 = c.place(10);
    for (let n = 0; n < 250; n++) c.step(s2, 0.002, NONE);
    const v = c.centerOfMass(s2).v;
    expect(Math.hypot(v[0], v[2])).toBeCloseTo(g * Math.sin(0.1) * 0.5, 1);
  });

  it('parked across a 10 % bank it stays put (the tires hold it sideways at rest)', () => {
    const c = car(base(), [{ distance: 60, path: 'straight', radius: 0, grade: 0, bank: Math.atan(0.1) }] as SurfaceSegment[]);
    const st = c.place(10);
    const p0 = c.centerOfMass(st).p;
    for (let n = 0; n < 1500; n++) c.step(st, 0.002, NONE);
    const p1 = c.centerOfMass(st).p;
    expect(Math.hypot(p1[0] - p0[0], p1[1] - p0[1])).toBeLessThan(1e-3);
  });

  it('braking at 0.5 g from 20 m/s: stops in v² / (2 a), dives as the steady solve says, then stays stopped', () => {
    const p = base();
    const c = car(p);
    const st = c.place(10);
    st.v = [20, 0, 0];
    // Shares by the brake bias (0.6 front), 0.5 g in all.
    const Bt = 0.5 * c.totalMass * g;
    const brake = { FL: 0.3 * Bt, FR: 0.3 * Bt, RL: 0.2 * Bt, RR: 0.2 * Bt };
    for (let n = 0; n < 100; n++) c.step(st, 0.002, { brake }); // settle into the stop
    const x0 = c.centerOfMass(st).p[0], v0 = c.centerOfMass(st).v[0];
    let pitch = NaN, x = x0, stopped = false;
    for (let n = 0; n < 5000 && !stopped; n++) {
      const e = c.step(st, 0.002, { brake });
      if (n === 500) pitch = c.attitude(st).pitch;
      for (const id of IDS) expect(e.tires[id].atLimit).toBe(false);
      const v = c.centerOfMass(st).v[0];
      if (v <= 0.01) { stopped = true; x = c.centerOfMass(st).p[0]; }
    }
    expect(stopped).toBe(true);
    expect((x - x0) / (v0 * v0 / (2 * 0.5 * g))).toBeCloseTo(1, 2);
    const dive = solveVehicle({ ...vehicleInputOf(p, asmOf(p), { lateralG: 0, brakingG: 0.5, accelG: 0 }), corners: c.corners });
    expect(-pitch / (dive.pose.pitch - c.steady.pose.pitch)).toBeCloseTo(1, 1);
    // Stopped, it holds.
    const xs = c.centerOfMass(st).p[0];
    for (let n = 0; n < 500; n++) c.step(st, 0.002, { brake });
    expect(Math.abs(c.centerOfMass(st).p[0] - xs)).toBeLessThan(0.02);
    expect(speedOf(c, st)).toBeLessThan(1e-3);
  });

  it('braking past the grip with ABS: each tire gives its peak, the car slows at their sum', () => {
    const c = car(base());
    const st = c.place(10);
    st.v = [20, 0, 0];
    const brake = { FL: 5000, FR: 5000, RL: 5000, RR: 5000 };
    for (let n = 0; n < 150; n++) c.step(st, 0.002, { brake });
    for (let n = 0; n < 100; n++) {
      const v0 = c.centerOfMass(st).v[0];
      const e = c.step(st, 0.002, { brake });
      const a = (c.centerOfMass(st).v[0] - v0) / 0.002;
      const sumCap = IDS.reduce((s, id) => s + e.tires[id].capX, 0);
      for (const id of IDS) expect(e.tires[id].atLimit).toBe(true);
      expect(-a / (sumCap / c.totalMass)).toBeCloseTo(1, 1);
    }
  });

  it('in a steady turn it rolls and loads its tires as the steady solve says, at the handling model\'s steer and sideslip', () => {
    const p = base();
    const c = car(p);
    const st = c.place(10);
    const u0 = 12, delta = 0.03;
    st.v = [u0, 0, 0];
    const drive = (s: WorldState): WorldDrive => {
      const f = 0.5 * c.totalMass * 2 * (u0 - speedOf(c, s));
      return { steer: { FL: delta, FR: delta }, drive: { RL: f, RR: f } };
    };
    for (let n = 0; n < 2500; n++) c.step(st, 0.002, drive(st));
    let e = c.evaluate(st, drive(st));
    const r = st.w[2], u = speedOf(c, st), ay = u * r;
    expect(u).toBeCloseTo(u0, 1);
    // Steady: one more second changes nothing.
    const r0 = r;
    for (let n = 0; n < 500; n++) e = c.step(st, 0.002, drive(st));
    expect(st.w[2]).toBeCloseTo(r0, 3);
    // Against the steady solve at that lateral acceleration.
    const asm = asmOf(p);
    const turn = solveVehicle({ ...vehicleInputOf(p, asm, { lateralG: ay / g, brakingG: 0, accelG: 0 }), corners: c.corners });
    const att = c.attitude(st);
    expect(att.roll / turn.pose.roll).toBeCloseTo(1, 1);
    for (const id of IDS) expect(e.tires[id].load / turn.corners[id].tireLoad).toBeCloseTo(1, 1);
    // The handling model at the same speed, yaw rate and tire loads: the steer and sideslip it needs.
    const hc = handlingCar(p, asm, Object.fromEntries(asm.corners.map((cc) => [cc.id, tirePressure(cc.tire.model)])) as never);
    const tires = Object.fromEntries(IDS.map((id) => [id, { fz: e.tires[id].load, gammaLeft: e.tires[id].gamma, fx: e.tires[id].fx }])) as Record<(typeof IDS)[number], TireNow>;
    const res = (d: number, v: number) => {
      const H = { v, r, eY: 0, ePsi: 0, delta: d, rack: 0, cmd: 0, atLock: false, want: d, K: 0 } as HandlingState;
      const f = handlingForces(hc, H, u, tires, { FL: d, FR: d, RL: 0, RR: 0 });
      return [f.sumFy - c.totalMass * u * r, f.mz];
    };
    let d = delta * 0.9, v = 0;
    for (let it = 0; it < 30; it++) {
      const f0 = res(d, v), fa = res(d + 1e-5, v), fb = res(d, v + 1e-5);
      const J = [[(fa[0]! - f0[0]!) / 1e-5, (fb[0]! - f0[0]!) / 1e-5], [(fa[1]! - f0[1]!) / 1e-5, (fb[1]! - f0[1]!) / 1e-5]];
      const det = J[0]![0]! * J[1]![1]! - J[0]![1]! * J[1]![0]!;
      d -= (J[1]![1]! * f0[0]! - J[0]![1]! * f0[1]!) / det;
      v -= (-J[1]![0]! * f0[0]! + J[0]![0]! * f0[1]!) / det;
    }
    expect(d / delta).toBeCloseTo(1, 1);
    // Sideslip at the CG: the handling model's v / u against the world's.
    const vc = c.centerOfMass(st).v;
    const fwd = [Math.cos(att.heading), Math.sin(att.heading)];
    const vy = -vc[0] * fwd[1]! + vc[1] * fwd[0]!;
    expect(Math.abs(vy / u - v / u)).toBeLessThan(0.003);
  });

  it('the tabulated tire peaks match the Magic Formula itself (to 0.5 %; past its top load, the formula itself)', () => {
    const t = peaksTable(DEFAULT_MF, 83, 4000);
    const err = (fz: number, gm: number) => {
      const a = t(fz, gm), b = mfPeaks(DEFAULT_MF, { fz, gamma: gm, pressure: 83 });
      return Math.max(Math.abs(a.x / b.x - 1), Math.abs(a.ky / b.ky - 1), Math.abs(a.y / b.y - 1), Math.abs(a.slideX - b.slideX));
    };
    let inside = 0, past = 0;
    for (let gm = -0.18; gm < 0.18; gm += 0.031) {
      for (let fz = 50; fz < 4000; fz += 137) inside = Math.max(inside, err(fz, gm));
      for (let fz = 4001; fz < 6000; fz += 211) past = Math.max(past, err(fz, gm));
    }
    expect(inside).toBeLessThan(5e-3);
    expect(past).toBe(0);
  });
});
