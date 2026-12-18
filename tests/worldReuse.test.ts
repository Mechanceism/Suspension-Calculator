// Round 17, R12d: the world model's reused records stay out of what it hands back.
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

describe('the world model reuses its records only where no one sees them (R12d)', () => {
  it('each step hands back its own tire records, wheel centers and springs', () => {
    const c = car(base());
    const st = c.place(10);
    const drive = { steer: {}, drive: { RL: 300, RR: 300 } };
    const a = c.step(st, 0.002, drive);
    const keep = JSON.parse(JSON.stringify({ t: a.tires, s: a.spring }));
    const b = c.step(st, 0.002, drive);
    expect(b.tires).not.toBe(a.tires);
    for (const id of IDS) {
      expect(b.tires[id]).not.toBe(a.tires[id]);
      expect(b.tires[id].wheelCenter).not.toBe(a.tires[id].wheelCenter);
      expect(b.spring[id]).not.toBe(a.spring[id]);
    }
    // The first step's records are as they were after it (the second step's stages didn't write into them).
    expect(JSON.parse(JSON.stringify({ t: a.tires, s: a.spring }))).toEqual(keep);
  });

  it('the center of mass follows the state (its last answer given again only for the same numbers)', () => {
    const c = car(base());
    const st = c.place(10);
    const g1 = c.centerOfMass(st), g2 = c.centerOfMass(st);
    expect(g2).toEqual(g1);
    expect(g2.p).not.toBe(g1.p);
    g2.p[0] = 99; // a caller's copy: changing it changes nothing kept
    expect(c.centerOfMass(st).p[0]).toBe(g1.p[0]);
    const moved = { ...clone(st), p: [st.p[0] + 1, st.p[1], st.p[2]] as typeof st.p };
    expect(c.centerOfMass(moved).p[0]).toBeCloseTo(g1.p[0] + 1, 9);
    st.q[0] += 0.01; // changed in place
    expect(c.centerOfMass(st).p).not.toEqual(g1.p);
  });
});
