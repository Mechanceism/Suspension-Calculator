import { describe, it, expect } from 'vitest';
import { assembleVehicle, type VehicleProblem, type TireForceModel } from '../src/core';
import { worldCar, type WorldState, type WorldDrive } from '../src/core/tests/world';
import { surfaceMap, surfaceAt, roadZ, centerAt, type SurfaceSegment } from '../src/core/tests/surface';
import { localPatch, roadPatch } from '../src/core/tire/geometry';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const problem: VehicleProblem = {
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
};
const flat: SurfaceSegment[] = [{ distance: 100, path: 'straight', radius: 0, grade: 0, bank: 0 }];
const road = (features: object[], rough?: object) => [{ distance: 100, path: 'straight', radius: 0, grade: 0, bank: 0, road: { features, rough } }] as SurfaceSegment[];
const kink: SurfaceSegment[] = [{ distance: 25, path: 'straight', radius: 0, grade: 0, bank: 0 }, { distance: 50, path: 'straight', radius: 0, grade: 0.1, bank: 0 }];
const NONE: WorldDrive = {};

/** The car settled at `at` (front axle), then let go at v (m/s) along the road with no drive or brakes, for T s: FL's wheel center, load, force direction and contact model, the car's speed. */
function roll(segs: SurfaceSegment[], at: number, v: number, T: number, h = 0.001) {
  const c = worldCar(problem, assembleVehicle(problem, { FL: geom })!, surfaceMap(segs));
  const st: WorldState = c.place(at);
  for (let n = 0; n < 200; n++) c.step(st, 0.002, NONE);
  st.v = [v, 0, 0];
  const rows: { x: number; z: number; load: number; lean: number; follows: boolean; speed: number }[] = [];
  const t0 = performance.now();
  for (let n = 0; n * h < T; n++) {
    const f = c.step(st, h, NONE).tires.FL;
    rows.push({ x: f.wheelCenter[0], z: f.wheelCenter[2], load: f.load, lean: f.normal[0], follows: f.follows, speed: Math.hypot(...c.centerOfMass(st).v) });
  }
  return { rows, ms: (performance.now() - t0) / rows.length };
}
const near = <T extends { x: number }>(rows: T[], x: number): T => rows.reduce((b, q) => (Math.abs(q.x - x) < Math.abs(b.x - x) ? q : b));
const maxStep = (rows: { load: number }[]) => rows.reduce((m, q, i) => (i ? Math.max(m, Math.abs(q.load - rows[i - 1]!.load)) : m), 0);

describe('the road under a footprint (round 11, M3c2)', () => {
  it('across a grade change the plane under a footprint turns smoothly where the road itself kinks', () => {
    const m = surfaceMap(kink);
    const foot = { half: 0.08, reach: 0.26 };
    let worstBase = 0, worstRoad = 0, worstZ = 0;
    let prev: ReturnType<typeof surfaceAt> | null = null;
    for (let s = 24.7; s <= 25.3; s += 0.002) {
      const c = centerAt(m, s);
      const a = surfaceAt(m, c.x, c.y, c.segment, foot);
      if (prev) {
        worstBase = Math.max(worstBase, Math.abs(a.base.normal.x - prev.base.normal.x));
        worstRoad = Math.max(worstRoad, Math.abs(a.normal.x - prev.normal.x));
        worstZ = Math.max(worstZ, Math.abs(a.base.z - prev.base.z));
      }
      // Beyond half a footprint from the join: the tangent plane itself.
      if (Math.abs(s - 25) > 0.081) { expect(a.base.normal.x).toBeCloseTo(a.normal.x, 12); expect(a.base.z).toBeCloseTo(a.z, 12); }
      prev = a;
    }
    // The road's own normal jumps by the grade change (0.1 rad); the footprint's turns over its length (0.16 m): ≈ 0.1 · 2 mm / 0.16 m a step.
    expect(worstRoad).toBeGreaterThan(0.09);
    expect(worstBase).toBeLessThan(0.0015);
    expect(worstZ).toBeLessThan(0.0003);
    expect(surfaceAt(m, 5, 0, 0, foot).rough).toBeNull();
  });

  it('rough surface and bumps / potholes within reach are the road the tire follows', () => {
    const m = surfaceMap(road([{ kind: 'bump', at: 20, length: 0.3, height: 40, side: 'both' }, { kind: 'pothole', at: 30, length: 0.06, height: 30, side: 'left' }]));
    const foot = { half: 0.08, reach: 0.26 };
    expect(surfaceAt(m, 19.7, 0, 0, foot).rough).toBeNull();
    expect(surfaceAt(m, 19.8, 0, 0, foot).rough).toEqual({ up: 0.04, fine: 0.3 });
    expect(surfaceAt(m, 30.2, 0.5, 0, foot).rough).toEqual({ up: 0, fine: 0.06 });
    const rough = surfaceMap(road([], { seed: 3, maxHeight: 20, scale: 0.5, coverage: 1 }));
    for (const x of [3, 7.31, 12.5]) {
      const a = surfaceAt(rough, x, 0.4, 0, foot), r = roadZ(rough, x, 0.4);
      expect(a.rough?.up).toBeCloseTo(0.02, 12);
      // The plane under it: the road without the rough surface (flat here).
      expect(a.base.z).toBeCloseTo(r.z - r.bumps, 12);
      expect(a.base.z).toBeCloseTo(0, 12);
      expect(Math.abs(r.bumps)).toBeGreaterThan(0);
    }
  });
});

describe('the tire on the real road (round 11, M3c2)', () => {
  it('on flat road the patch on the road is the slice patch, and a uniform rise is the same tire lower', () => {
    for (const tilt of [0, 0.05]) for (const h of [250, 240, 230]) {
      const lp = localPatch(profile, h, tilt), rp = roadPatch(profile, h, tilt, () => 0, 30);
      expect(rp.patch.area / lp.area - 1).toBeLessThan(0.01);
      expect(Math.abs(rp.patch.volume / lp.volume - 1)).toBeLessThan(0.01);
      expect(rp.lean).toBeCloseTo(0, 9);
      // 8 mm of road over the plane everywhere under the tire (along its normal): the tire 8 mm lower on flat road.
      const up = roadPatch(profile, h, tilt, () => 8, 30), low = roadPatch(profile, h - 8, tilt, () => 0, 30);
      expect(Math.abs(up.patch.volume / low.patch.volume - 1)).toBeLessThan(0.01);
      expect(Math.abs(up.patch.area / low.patch.area - 1)).toBeLessThan(0.01);
    }
  });

  it('an edge ahead leans the force back, one behind leans it forward; a pothole shorter than the patch is bridged', () => {
    const edge = (sign: number) => roadPatch(profile, 245, 0, (s, x) => (sign * x > 20 ? 15 : 0), 15, 5);
    expect(edge(1).lean).toBeGreaterThan(0.05);
    expect(edge(-1).lean).toBeLessThan(-0.05);
    expect(edge(-1).lean).toBeCloseTo(-edge(1).lean, 9);
    // 40 mm deep and 60 mm long, under the patch's middle: the chord is cut, but most of it still bears.
    const flatP = roadPatch(profile, 245, 0, () => 0, 0, 10);
    const hole = roadPatch(profile, 245, 0, (s, x) => (Math.abs(x) < 30 ? -40 : 0), 0, 10);
    expect(hole.patch.area).toBeGreaterThan(0.45 * flatP.patch.area);
    expect(hole.patch.area).toBeLessThan(0.75 * flatP.patch.area);
  });

  it('a long bump is followed, a short pothole bridged, and a short steep bump pushes the car back', () => {
    // 30 mm over 4 m: the wheel center rises with it.
    const long = roll(road([{ kind: 'bump', at: 20, length: 4, height: 30, side: 'both' }]), 18.5, 1, 4);
    const before = near(long.rows, 19.5).z;
    expect(near(long.rows, 22).z - before).toBeCloseTo(0.03, 2);
    expect(Math.abs(near(long.rows, 22).z - before - 0.03)).toBeLessThan(1.5e-3);
    // 40 mm deep, 60 mm long (under half the patch): the wheel dips a little.
    const hole = roll(road([{ kind: 'pothole', at: 20, length: 0.06, height: 40, side: 'both' }]), 19, 1, 1.5);
    const dip = near(hole.rows, 19.5).z - Math.min(...hole.rows.filter((r) => r.x > 19.7 && r.x < 20.4).map((r) => r.z));
    expect(dip).toBeGreaterThan(1e-3);
    expect(dip).toBeLessThan(0.25 * 0.04);
    // 40 mm over 0.3 m at 3 m/s with nothing driving: the force leans back off the bump's face and the car slows.
    const step = roll(road([{ kind: 'bump', at: 20, length: 0.3, height: 40, side: 'both' }]), 19, 3, 0.6);
    expect(Math.min(...step.rows.map((r) => r.lean))).toBeLessThan(-0.2);
    expect(Math.min(...step.rows.map((r) => r.speed))).toBeLessThan(2.9);
  });

  it('switching to the road shape near a bump changes nothing on flat road; rolling onto a grade has no step in the load', () => {
    const r = roll(road([{ kind: 'bump', at: 20, length: 4, height: 30, side: 'both' }]), 19, 1, 1);
    const k = r.rows.findIndex((q) => q.follows);
    expect(k).toBeGreaterThan(0);
    expect(Math.abs(r.rows[k]!.load - r.rows[k - 1]!.load)).toBeLessThan(0.5);
    // At 3 m/s onto a 10 % grade: the load builds over the footprint (a step of ≈ 365 N each 1 ms on the road's own kink).
    expect(maxStep(roll(kink, 23, 3, 1.5).rows)).toBeLessThan(100);
  });

  it('a second on a rough course in reasonable time, on the road', () => {
    const smooth = roll(flat, 19, 10, 0.3);
    const rough = roll(road([], { seed: 3, maxHeight: 20, scale: 0.5, coverage: 1 }), 19, 10, 1);
    expect(rough.rows.every((q) => q.follows)).toBe(true);
    // Plain node: ≈ 0.09 ms a step on smooth road, 0.3 on rough; the test runner is slower and noisier.
    expect(rough.ms).toBeLessThan(20 * Math.max(smooth.ms, 0.5));
    expect(Math.min(...rough.rows.map((q) => q.load))).toBeGreaterThanOrEqual(0);
    expect(Math.abs(rough.rows.at(-1)!.speed - 10)).toBeLessThan(0.5);
  });
});
