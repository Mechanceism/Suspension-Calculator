// Round 47, B11: every preset's own parts — its brakes, tires, frame, seat, where its engine sits and its steering — realistic for its class.
import { describe, it, expect } from 'vitest';
import { CAR_PROFILES, carProfileDesign } from '../src/app/carProfiles';
import { brakesOf, buildVehicleProblem } from '../src/app/optimizer';
import { fitsWheel } from '../src/core/vehicle/brakes';
import { torqueReactionOf } from '../src/app/torqueReaction';
import { shimmyParams, shimmyKicks } from '../src/core/optimize/shimmyOf';
import { evaluateVehicle, vehicleGoalValue } from '../src/core/optimize/vehicle';
import { characterValues } from '../src/app/character';
import { runTest } from '../src/core';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import type { AppState } from '../src/app/store';

const G = 9.81;
const cars = CAR_PROFILES.map((c) => [c.id, carProfileDesign(c.id)] as const);

describe('the preset cars’ parts (round 47, B11)', () => {
  it('brakes: each its own class’s, fitting its wheels, able to lock its tires with room to spare', () => {
    for (const [id, d] of cars) {
      const spec = CAR_PROFILES.find((c) => c.id === id)!;
      expect(spec.brakeParts, id).toBeDefined();
      const b = brakesOf({ ...d, brakes: { ...d.brakes, on: true } } as never)!;
      // Hydraulics off by default: the tests brake as the bias says until they're turned on.
      expect(d.brakes.on, id).toBe(false);
      const muX = d.tires[0]!.grip.pDx1.value;
      const total = b.capacity.axleForce.front + b.capacity.axleForce.rear;
      expect(total, id).toBeGreaterThan(1.3 * d.vehicle.mass.value * G * muX);
      for (const a of ['front', 'rear'] as const) {
        const braked = a === 'front' ? d.settings.FL.brake !== 'none' : d.settings.RL.brake !== 'none';
        if (braked) expect(fitsWheel(b.system[a], b.room[a]), `${id} ${a}`).toBe(true);
      }
    }
    // A race car's pedal is heavier and unboosted; a road car's boosted.
    const of = (id: string) => cars.find((c) => c[0] === id)![1].brakes;
    expect(of('fsae').boost.value).toBe(1);
    expect(of('formula').boost.value).toBe(1);
    expect(of('road').boost.value).toBeGreaterThan(2);
    expect(of('pickup').boost.value).toBeGreaterThan(of('road').boost.value);
  });

  it('tires: grip, stiffness, rolling and relaxation by class; racing slicks the grippiest, load-sensitive', () => {
    const tire = (id: string) => cars.find((c) => c[0] === id)![1].tires[0]!.grip;
    const veh = (id: string) => cars.find((c) => c[0] === id)![1].vehicle;
    for (const [id, d] of cars) {
      const g = d.tires[0]!.grip;
      expect(g.pDy1.value, id).toBeGreaterThanOrEqual(0.8);
      expect(g.pDy1.value, id).toBeLessThanOrEqual(1.6);
      expect(d.vehicle.rollingResistance.value, id).toBeGreaterThanOrEqual(0.008);
      expect(d.vehicle.rollingResistance.value, id).toBeLessThanOrEqual(0.025);
      expect(d.vehicle.relaxation.value, id).toBeGreaterThan(0);
    }
    for (const id of ['fsae', 'formula']) {
      expect(tire(id).pDy1.value).toBeGreaterThanOrEqual(1.5);
      expect(tire(id).pDy2.value).toBeLessThan(0);
    }
    expect(tire('road').pDy1.value).toBe(1);
    expect(tire('utv').pDy1.value).toBeLessThan(tire('road').pDy1.value);
    expect(tire('ev').pDx1.value).toBeLessThan(tire('road').pDx1.value);
    expect(veh('ev').rollingResistance.value).toBeLessThan(veh('road').rollingResistance.value);
    expect(veh('trophy').relaxation.value).toBeGreaterThan(veh('fsae').relaxation.value);
  });

  it('frame and seat: a kart rigid, the rest twisting by build; the driver where they sit', () => {
    const veh = (id: string) => cars.find((c) => c[0] === id)![1].vehicle;
    expect(veh('kart').frameStiffness.value).toBe(0);
    expect(veh('fsae').frameStiffness.value).toBeLessThan(veh('road').frameStiffness.value);
    expect(veh('supercar').frameStiffness.value).toBeGreaterThan(veh('road').frameStiffness.value);
    for (const [id, d] of cars) {
      const v = d.vehicle;
      // The seat inside the wheelbase and above the road.
      const behindFront = -v.cgZ.value - v.seatAhead.value;
      expect(behindFront, id).toBeGreaterThan(0);
      expect(behindFront, id).toBeLessThan(v.wheelbase.value);
      expect(v.cgY.value + v.seatAbove.value, id).toBeGreaterThan(50);
    }
    // A formula or FSAE driver lies low, below the CG; a pickup's sits above it.
    expect(veh('formula').seatAbove.value).toBeLessThan(0);
    expect(veh('fsae').seatAbove.value).toBeLessThan(0);
    expect(veh('pickup').seatAbove.value).toBeGreaterThan(0);
  });

  it('engines where they sit: mid-engined cars in the rear half; a torque reaction only where a shaft turns a solid axle or twists the frame', () => {
    const at = (id: string) => cars.find((c) => c[0] === id)![1];
    for (const id of ['fsae', 'supercar', 'mower', 'utv', 'formula']) expect(at(id).powertrain.sits, id).toBe('rear');
    const reacting = cars.filter(([, d]) => torqueReactionOf(d)).map(([id, d]) => [id, Object.keys(torqueReactionOf(d)!)]);
    // The trophy truck and the pickup: a front engine, a shaft to a live rear axle. The UTV: its engine behind the seats, a
    // shaft forward to the front differential, twisting its frame.
    expect(reacting).toEqual([['trophy', ['rear']], ['pickup', ['rear']], ['utv', ['front']]]);
  });

  it('steering: each class’s overall ratio; its damper by power steering; its worn free play the roadworthy limit over the ratio (B12)', () => {
    // The overall ratio (steering wheel ÷ road wheels) each was set for (MATH § The preset cars' parts).
    const want: Record<string, number> = { road: 15, fsae: 6, kart: 3, trophy: 15, supercar: 13.5, mower: 13.8, ev: 14.5, pickup: 18, utv: 13, formula: 11.3 };
    for (const [id, d] of cars) {
      const { problem: p } = buildVehicleProblem({ ...d, tests: [] } as never);
      const pr = shimmyParams(p)!;
      const r = Math.sqrt(p.shimmy!.steeringWheelInertia / pr.wheelInertia);
      expect(1 / r, id).toBeGreaterThan(want[id]! * 0.95);
      expect(1 / r, id).toBeLessThan(want[id]! * 1.05);
      // The worn free play: 13 mm at a 380 mm rim (3.92°) for a rack, 75 mm (22.6°) for the mower's steering box, over the ratio.
      const rim = ((id === 'mower' ? 75 : 13) / 190) * (180 / Math.PI);
      expect(d.shimmy.freePlay.value, id).toBeCloseTo(rim * r, 1);
      const assisted = d.settings.FL.powerSteering;
      expect(d.shimmy.shimDamper.value, id).toBe(id === 'trophy' ? 250 : assisted ? 80 : 20);
    }
  });

  it('worn parts with those values: no shimmy to 35 m/s but the formula car’s, which has no steering damper, past 30 m/s', () => {
    for (const [id, d] of cars) {
      const { problem: p } = buildVehicleProblem({ ...d, tests: [] } as never);
      for (const u of [15, 25, 35]) {
        const k = shimmyKicks(p, u)!;
        expect(k.fresh.shimmies, `${id} new at ${u}`).toBe(false);
        expect(k.worn.shimmies, `${id} worn at ${u}`).toBe(id === 'formula' && u === 35);
      }
    }
  });

  it('load cases its own tires reach; every preset evaluated on them, its load transfer a little ahead of its weight', () => {
    for (const [id, d] of cars) {
      const spec = CAR_PROFILES.find((c) => c.id === id)!;
      const g = d.tires[0]!.grip;
      expect(d.vehicleOptimizer.lateralG.value, id).toBeLessThanOrEqual(0.9 * g.pDy1.value + 1e-9);
      expect(d.vehicleOptimizer.lateralG.value, id).toBeLessThanOrEqual((0.8 * (spec.front.halfTrack + spec.rear.halfTrack)) / 2 / spec.cgHeight + 1e-9);
      expect(d.vehicleOptimizer.brakingG.value, id).toBeLessThanOrEqual(0.9 * g.pDx1.value + 1e-9);
      const p = buildVehicleProblem({ ...d, tests: [] } as never).problem;
      const e = evaluateVehicle(p, Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry])) as never);
      expect(e, id).not.toBeNull();
      // (A kart and a mower have no suspension to balance it: their rear takes most.)
      if (id === 'kart' || id === 'mower') continue;
      const lltd = vehicleGoalValue('lltd', p, e!)!;
      expect(lltd - 100 * spec.frontShare, id).toBeGreaterThan(-1);
      expect(lltd - 100 * spec.frontShare, id).toBeLessThan(13);
    }
  });

  it('hardpoints: a road car’s rear toe-in; the pickup’s kingpin inclined as a truck’s (its scrub radius smaller)', () => {
    const at = (id: string) => cars.find((c) => c[0] === id)![1];
    for (const id of ['road', 'ev']) expect(at(id).corners.RL.geom.scalars.staticToe.value, id).toBe(0.1);
    const v = characterValues(at('pickup'));
    expect(v['front.kpi']!).toBeGreaterThan(10);
    expect(v['front.kpi']!).toBeLessThan(11.5);
  });

  it('the supercar’s downforce counted in what its tires can give: Autocross (simple) not beyond its grip', () => {
    const d = { ...carProfileDesign('supercar'), tests: [] } as unknown as AppState;
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Autocross (simple)'))!.make(), id: 't' } as TestDesign;
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
    expect(r.segments.flatMap((s) => s.findings).filter((f) => f.check === 'beyondGrip')).toEqual([]);
  }, 120000);
});
