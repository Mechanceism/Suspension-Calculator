import { describe, it, expect } from 'vitest';
import { assembleVehicle, parseAero, type VehicleProblem, type TireForceModel, type AeroModel } from '../src/core';
import { worldCar, type WorldState, type WorldDrive } from '../src/core/tests/world';
import { vehicleInputOf } from '../src/core/optimize/vehicle';
import { solveVehicle, type VehicleResult } from '../src/core/vehicle/vehicle';
import { aeroLoads, loadsSummary, aeroForces } from '../src/core/vehicle/aero';
import { surfaceMap, type SurfaceSegment } from '../src/core/tests/surface';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

// Round 30, A2: aero version 2's six components on the body, in the steady solve and over time.
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const WB = 1550;
const base = (over: Partial<VehicleProblem> = {}): VehicleProblem => ({
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * WB }, wheelbase: WB, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  ...over,
});
const flat: SurfaceSegment[] = [{ distance: 400, path: 'straight', radius: 0, grade: 0, bank: 0 }];
const IDS = ['FL', 'FR', 'RL', 'RR'] as const;
const asmOf = (p: VehicleProblem) => assembleVehicle(p, { FL: geom })!;
const car = (p: VehicleProblem) => worldCar(p, asmOf(p), surfaceMap(flat));
const NONE: WorldDrive = {};
const v2 = (o: object): AeroModel => {
  const r = parseAero(JSON.stringify({ format: 'suspension-aero', version: 2, ...o }));
  expect(r.errors).toEqual([]);
  return r.model!;
};
const air = (model: AeroModel): VehicleProblem['aero'] => ({ model, rho: 1.2 });

// Version 1's constant areas, and the same said as version 2: the drag at its height (its point along the car doesn't
// matter: it is along the car), the lift at one point with the pitch moment that splits it as the axles had it.
const CdA = 0.9, ClAf = -0.6, ClAr = -0.9, H = 400, zRef = -700;
const V1: AeroModel = { name: 'v1', CdA, ClAf, ClAr, rideHeightRef: 'absolute', dragHeight: H };
const V2 = v2({ ref: [0, H, zRef], samples: [{ CdA, ClA: ClAf + ClAr, CmPitchA: (WB / 1000) * ClAr + (zRef / 1000) * (ClAf + ClAr) }] });

describe('aero version 2 on the body (round 30, A2)', () => {
  it('the loads read as the axles\' lift: a force at its point and a pitch moment', () => {
    const s = { rh: { front: 100, rear: 100 }, rh0: { front: 100, rear: 100 }, yaw: 0, roll: 0, wheelbase: WB };
    const q = 0.5 * 1.2 * 30 * 30;
    const mid = loadsSummary(aeroLoads({ model: v2({ ref: [0, 0, -WB / 2], samples: [{ ClA: -2 }] }), rho: 1.2, speed: 30 }, s), WB);
    expect(mid.liftF).toBeCloseTo(-q, 6);
    expect(mid.liftR).toBeCloseTo(-q, 6);
    // + pitch = nose down: the front pushed down, the rear lifted, nothing in all.
    const pitch = loadsSummary(aeroLoads({ model: v2({ ref: [0, 0, 0], samples: [{ CmPitchA: 0.31 }] }), rho: 1.2, speed: 30 }, s), WB);
    expect(pitch.liftR).toBeCloseTo((q * 0.31) / (WB / 1000), 6);
    expect(pitch.liftF).toBeCloseTo(-pitch.liftR, 6);
    // The equivalent of version 1 reads as it.
    const a = aeroForces({ model: V2, rho: 1.2, speed: 30 }, s.rh, s.rh0, {}, WB), b = aeroForces({ model: V1, rho: 1.2, speed: 30 }, s.rh, s.rh0, {}, WB);
    for (const k of ['drag', 'liftF', 'liftR'] as const) expect(a[k]).toBeCloseTo(b[k], 6);
  });

  it('the steady solve: a version 2 file saying what a version 1 model says gives the same car', () => {
    const solve = (m: AeroModel) => {
      const p = base({ aero: air(m) });
      return solveVehicle({ ...vehicleInputOf(p, asmOf(p), { lateralG: 0.6, brakingG: 0, accelG: 0 }), aero: { model: m, rho: 1.2, speed: 40 } });
    };
    // The lift alone, its point the body's origin (the front axle, where version 1's front lift acts): the same.
    const g0 = asmOf(base()).groundY;
    const lift1: AeroModel = { ...V1, CdA: 0 };
    const lift2 = v2({ ref: [0, -g0, 0], samples: [{ ClA: ClAf + ClAr, CmPitchA: (WB / 1000) * ClAr }] });
    const a0 = solve(lift2), b0 = solve(lift1);
    expect(a0.converged).toBe(true);
    expect(Math.abs(a0.pose.heave - b0.pose.heave)).toBeLessThan(1e-3);
    expect(Math.abs(a0.pose.pitch - b0.pose.pitch)).toBeLessThan(1e-5);
    expect(Math.abs(a0.pose.roll - b0.pose.roll)).toBeLessThan(1e-5);
    for (const id of IDS) expect(Math.abs(a0.corners[id].tireLoad / b0.corners[id].tireLoad - 1)).toBeLessThan(1e-4);
    // With the drag, and the lift at a point up on the body: a version 2 point is on the body (it heaves, pitches and
    // rolls with it), version 1's drag height and axles stay put, so they part by that much (here ~0.1 mm, ~1 % roll).
    const a = solve(V2), b = solve(V1);
    expect(a.converged).toBe(true);
    expect(Math.abs(a.pose.heave - b.pose.heave)).toBeLessThan(0.2);
    expect(Math.abs(a.pose.pitch - b.pose.pitch)).toBeLessThan(3e-4);
    expect(Math.abs(a.pose.roll - b.pose.roll)).toBeLessThan(3e-4);
    for (const id of IDS) expect(Math.abs(a.corners[id].tireLoad / b.corners[id].tireLoad - 1)).toBeLessThan(1e-2);
    expect(a.aero!.drag).toBeCloseTo(b.aero!.drag, 6);
    expect(a.aero!.liftF).toBeCloseTo(b.aero!.liftF, 1);
    expect(a.aero!.outside).toBeUndefined();
  });

  it('over time: the same forces and the same accelerations as version 1 driving straight', () => {
    const at = (m: AeroModel) => {
      const c = car(base({ aero: air(m) }));
      const st = c.place(10);
      st.v = [30, 0, 0];
      return c.evaluate(st, NONE);
    };
    const a = at(V2), b = at(V1);
    for (const k of ['drag', 'liftF', 'liftR'] as const) expect(a.aero![k] / b.aero![k]).toBeCloseTo(1, 4);
    for (let i = 0; i < 6; i++) expect(Math.abs(a.acc[i]! - b.acc[i]!)).toBeLessThan(1e-3 * Math.max(1, Math.abs(b.acc[i]!)));
  });

  it('the roll and yaw moments turn the body as their signs say (+ roll lifts the left side, + yaw turns the nose left)', () => {
    const at = (m?: AeroModel) => {
      const c = car(base(m ? { aero: air(m) } : {}));
      const st = c.place(10);
      st.v = [30, 0, 0];
      return c.evaluate(st, NONE);
    };
    const none = at();
    const roll = at(v2({ ref: [0, 300, -700], samples: [{ CmRollA: 0.2 }] }));
    const yaw = at(v2({ ref: [0, 300, -700], samples: [{ CmYawA: 0.2 }] }));
    expect(roll.acc[3]! - none.acc[3]!).toBeGreaterThan(0);
    expect(yaw.acc[5]! - none.acc[5]!).toBeGreaterThan(0);
  });

  it('a sweep run to one side reads mirrored the other way; past its samples it holds and says so', () => {
    const m = v2({ ref: [0, 300, -700], samples: [{ at: { yaw: 0 }, CsA: 0 }, { at: { yaw: 10 }, CsA: -0.5 }] });
    const side = (vy: number) => {
      const c = car(base({ aero: air(m) }));
      const st = c.place(10);
      st.v = [20, vy, 0];
      return c.evaluate(st, NONE).aero!;
    };
    const q = 0.5 * 1.2 * (20 * 20 + 2 * 2);
    const yawDeg = Math.atan2(2, 20) * 180 / Math.PI;
    const left = side(2), right = side(-2);
    expect(left.side / (q * -0.05 * yawDeg)).toBeCloseTo(1, 2);
    expect(right.side).toBeCloseTo(-left.side, 6);
    expect(left.outside).toBeUndefined();
    const far = side(8);
    expect(far.outside).toEqual(['yaw']);
    expect(far.side / (0.5 * 1.2 * (400 + 64) * -0.5)).toBeCloseTo(1, 4);
    // The steady solve too: ride heights past the samples.
    const rh = v2({ ref: [0, 300, -700], samples: [{ at: { rhF: 40, rhR: 50 }, ClA: -1 }, { at: { rhF: 60, rhR: 70 }, ClA: -1.2 }] });
    const p = base({ aero: air(rh) });
    const r: VehicleResult = solveVehicle({ ...vehicleInputOf(p, asmOf(p), { lateralG: 0, brakingG: 0, accelG: 0 }), aero: { model: rh, rho: 1.2, speed: 30 } });
    expect(r.aero!.outside).toEqual(expect.arrayContaining(['rhF', 'rhR']));
  });

  it('the Aero nodes\' constant areas add to the file\'s', () => {
    const s = { rh: { front: 100, rear: 100 }, rh0: { front: 100, rear: 100 }, yaw: 0, roll: 0, wheelbase: WB };
    const m: AeroModel = { ...V2, parts: { CdA: 0.2, ClAf: -0.3, ClAr: -0.1 } };
    const q = 0.5 * 1.2 * 900;
    const a = aeroForces({ model: m, rho: 1.2, speed: 30 }, s.rh, s.rh0, {}, WB);
    expect(a.drag).toBeCloseTo(q * (CdA + 0.2), 6);
    expect(a.liftF).toBeCloseTo(q * (ClAf - 0.3), 6);
    expect(a.liftR).toBeCloseTo(q * (ClAr - 0.1), 6);
  });
});
