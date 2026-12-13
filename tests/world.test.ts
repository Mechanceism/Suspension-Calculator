import { describe, it, expect } from 'vitest';
import { assembleVehicle, type VehicleProblem, type TireForceModel } from '../src/core';
import { worldCar, type WorldState } from '../src/core/tests/world';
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
const flat: SurfaceSegment[] = [{ distance: 60, path: 'straight', radius: 0, grade: 0, bank: 0 }];
const IDS = ['FL', 'FR', 'RL', 'RR'] as const;
const car = (p: VehicleProblem, segs = flat) => worldCar(p, assembleVehicle(p, { FL: geom })!, surfaceMap(segs));
const clone = (s: WorldState): WorldState => JSON.parse(JSON.stringify(s));

describe('the car in one world frame (round 11, M3b)', () => {
  it('placed at rest on level ground it stays at the steady solve\'s loads and travels', () => {
    const c = car(base());
    const st = c.place(10);
    const p0 = [...st.p];
    let e = c.evaluate(st);
    for (const id of IDS) expect(e.tires[id].load / c.staticLoad[id]).toBeCloseTo(1, 2);
    for (let n = 0; n < 500; n++) e = c.step(st, 0.002);
    IDS.forEach((id, k) => {
      expect(e.tires[id].load / c.staticLoad[id]).toBeCloseTo(1, 2);
      expect(Math.abs(st.q[k] * 1000 - c.steady.corners[id].travel)).toBeLessThan(0.2);
    });
    expect(Math.hypot(st.p[0] - p0[0]!, st.p[1] - p0[1]!, st.p[2] - p0[2]!)).toBeLessThan(5e-4);
  });

  it('without damping, bouncing on its springs and tires keeps its energy', () => {
    const c = car(base({ ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 0 } }, des(0, 0)));
    const st = c.place(10);
    st.p[2] += 0.01;
    st.w = [0.3, 0.2, 0];
    const E0 = c.energy(st);
    let worst = 0;
    for (let n = 0; n < 2000; n++) {
      c.step(st, 0.001);
      if (n % 50 === 49) worst = Math.max(worst, Math.abs(c.energy(st) - E0));
    }
    // Against the energy put in (≈ m g · 1 cm ≈ 30 J, and the spin). At 1 ms it stays within ≈ 0.23 J with no trend (back to
    // −0.03 J after 2 s); at the 2 ms the runs use the stiff tires lose ≈ 0.4 J over 2 s, the integrator's own loss.
    expect(worst).toBeLessThan(0.5);
  });

  it('in the air it turns about its own center of mass: the CG flies a parabola, its angular momentum stays', () => {
    const c = car(base());
    const st = c.place(10);
    st.p[2] += 20;
    st.v = [10, 0, 3];
    st.w = [0.5, -2, 0.3];
    const g0 = c.centerOfMass(st), H0 = c.angularMomentum(st);
    for (let n = 1; n <= 500; n++) {
      c.step(st, 0.002);
      if (n % 100 === 0) {
        const t = n * 0.002;
        const g = c.centerOfMass(st);
        expect(g.p[0]).toBeCloseTo(g0.p[0] + g0.v[0] * t, 4);
        expect(g.p[1]).toBeCloseTo(g0.p[1] + g0.v[1] * t, 4);
        expect(g.p[2]).toBeCloseTo(g0.p[2] + g0.v[2] * t - 0.5 * 9.80665 * t * t, 4);
        const H = c.angularMomentum(st);
        for (let a = 0; a < 3; a++) expect(Math.abs(H[a]! - H0[a]!)).toBeLessThan(0.002 * Math.hypot(...H0));
      }
    }
  });

  it('settles on a banked, graded road where the road holds it (normal forces only: it slides down the slope)', () => {
    const c = car(base(), [{ distance: 60, path: 'straight', radius: 0, grade: 0.05, bank: 0 }]);
    const st = c.place(10);
    const s0 = clone(st);
    for (let n = 0; n < 250; n++) c.step(st, 0.002);
    // Without the tires' grip along the road (M3c) the car rolls back down the 5 % grade: g sin γ.
    const a = (2 * (st.p[0] - s0.p[0])) / 0.5 ** 2;
    expect(a).toBeCloseTo(-9.80665 * Math.sin(0.05) * Math.cos(0.05), 1);
  });

  it('one wheel hopping off a slope changes nothing else: along the slope the CG still gains g sin γ (no road / air switch)', () => {
    const c = car(base({ ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 0 } }, des(0, 0)), [{ distance: 60, path: 'straight', radius: 0, grade: 0.1, bank: 0 }]);
    const st = c.place(10);
    st.qd[0] = 2; // the front-left wheel flicked up off the road
    const t: [number, number, number] = [Math.cos(0.1), 0, Math.sin(0.1)];
    const along = () => { const g = c.centerOfMass(st); return g.v[0] * t[0] + g.v[2] * t[2]; };
    const v0 = along();
    let off = false;
    for (let n = 1; n <= 300; n++) {
      const e = c.step(st, 0.001);
      if (e.tires.FL.load === 0) off = true;
      if (n % 50 === 0) expect(along() - v0).toBeCloseTo(-9.80665 * Math.sin(0.1) * n * 0.001, 4);
    }
    expect(off).toBe(true);
  });
});
