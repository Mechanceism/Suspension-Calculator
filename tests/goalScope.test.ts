// Round 16, R3 (the user: the Corner goals didn't reach the Tests optimizer; a goal for the front tires only, or the left
// ones, the same kind more than once): whole-car goals with a scope (the corners they are about), each row scored on
// its own, and Corner goals kept for each design by the whole-car optimizer.
import { describe, it, expect } from 'vitest';
import {
  evaluateVehicle, vehicleGoalValue, vehicleObjective, optimizeVehicle,
  type TireForceModel, type VehicleProblem, type VehicleVariable,
} from '../src/core';
import { sampleCorner, goalValue } from '../src/core/optimize/corner';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12 };
const NONE = { antiRollBar: { kind: 'none' as const }, heaveSpring: { kind: 'none' as const } };
const base: VehicleProblem = {
  designs: { FL: des, RL: des },
  roots: { FL: 'FL', FR: 'FL', RL: 'RL', RR: 'RL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: NONE, rear: NONE },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50,
  cases: { lateralG: 1, brakingG: 1, accelG: 0 },
  goals: [], variables: [],
};
const geoms = { FL: geom, RL: geom };

describe('a whole-car goal with a scope (R3)', () => {
  it('grip and contact area: the tires in scope summed; all four = front + rear', () => {
    const e = evaluateVehicle(base, geoms)!;
    for (const kind of ['grip', 'contactArea'] as const) {
      const all = vehicleGoalValue(kind, base, e)!;
      const front = vehicleGoalValue(kind, base, e, ['FL', 'FR'])!;
      const rear = vehicleGoalValue(kind, base, e, ['RL', 'RR'])!;
      expect(front + rear).toBeCloseTo(all, 9);
      expect(vehicleGoalValue(kind, base, e, ['FL'])!).toBeLessThan(front);
      expect(vehicleGoalValue(kind, base, e, ['FL', 'FR', 'RL', 'RR'])).toBeCloseTo(all, 12);
    }
  });

  it('inclination: the outside tire of the axles in scope (the cornering case turns one way)', () => {
    const e = evaluateVehicle(base, geoms)!;
    const all = vehicleGoalValue('inclination', base, e)!;
    const f = vehicleGoalValue('inclination', base, e, ['FL'])!, r = vehicleGoalValue('inclination', base, e, ['RR'])!;
    expect((f + r) / 2).toBeCloseTo(all, 9);
    // FL and FR are the same axle: the same outside tire.
    expect(vehicleGoalValue('inclination', base, e, ['FR'])).toBeCloseTo(f, 12);
  });

  it('bump steer: only the designs in scope', () => {
    const toed = { ...geom, tieRod: { ...geom.tieRod, inner: { ...geom.tieRod.inner, y: geom.tieRod.inner.y + 15 } } };
    const p = { ...base, designs: { FL: des, RL: { ...des, geometry: toed } } };
    const e = evaluateVehicle(p, { FL: geom, RL: toed })!;
    const front = vehicleGoalValue('bumpSteer', p, e, ['FL', 'FR'])!, rear = vehicleGoalValue('bumpSteer', p, e, ['RR'])!;
    expect(rear).toBeGreaterThan(front);
    expect(vehicleGoalValue('bumpSteer', p, e)).toBeCloseTo(Math.max(front, rear), 12);
  });

  it('the same kind twice, other corners: each scored on its own', () => {
    const one = vehicleObjective({ ...base, goals: [{ kind: 'inclination', target: -1, weight: 1 }] });
    const two = vehicleObjective({ ...base, goals: [{ kind: 'inclination', target: -1, weight: 1, corners: ['FL', 'FR'] }, { kind: 'inclination', target: -3, weight: 1, corners: ['RL', 'RR'] }] });
    const r1 = one.residuals(one.x0)!, r2 = two.residuals(two.x0)!;
    // (The inclination goal is two residuals here: one row's, then the other's.)
    const n = r1.length;
    expect(r2.length).toBe(2 * n);
    expect(r2.slice(0, n)).toEqual(r1);
    // The rear row's own target: 2° further, 2 / 0.05 tolerance more miss.
    r2.slice(n).forEach((v, i) => expect(v - r1[i]!).toBeCloseTo(2 / 0.05, 6));
  });
});

describe('Corner goals kept by the whole-car optimizer (R3)', () => {
  const camberGain = (g: typeof geom) => goalValue('camberGain', sampleCorner(g, { droop: -50, bump: 50, samples: 9, goals: [{ kind: 'camberGain', target: 0, weight: 1 }] })!)!;

  it('a design goal adds its residuals, scored from that design’s own sweep', () => {
    const plain = vehicleObjective(base);
    const p = { ...base, designGoals: [{ root: 'FL' as const, goal: { kind: 'camberGain' as const, target: -3, weight: 1 } }] };
    const o = vehicleObjective(p);
    expect(o.residuals(o.x0)!.length).toBe(plain.residuals(plain.x0)!.length + 9);
  });

  it('moves the free points toward it, and reports it before and after', () => {
    const vars: VehicleVariable[] = [{ root: 'FL', point: 'ucaOut', axis: 0, lo: geom.uca.out.x - 25, hi: geom.uca.out.x + 25 }];
    const start = camberGain(geom);
    const target = start - 1;
    const p: VehicleProblem = { ...base, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, tableSamples: 9, variables: vars, maxIterations: 6,
      designGoals: [{ root: 'FL', goal: { kind: 'camberGain', target, weight: 1 } }] };
    const r = optimizeVehicle(p);
    const rep = r.designGoals![0]!;
    expect(rep.root).toBe('FL');
    expect(rep.before).toBeCloseTo(start, 6);
    // Toward the target, until the free point reaches its range's end.
    expect(rep.after!).toBeLessThan(start - 0.1);
    expect(r.variables[0]!.atLimit).toBe(true);
    expect(camberGain(r.geometries.FL!)).toBeCloseTo(rep.after!, 6);
  }, 180_000);
});
