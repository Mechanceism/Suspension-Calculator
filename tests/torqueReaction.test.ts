import { describe, it, expect } from 'vitest';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem } from '../src/app/optimizer';
import { assembleVehicle, vehicleInputOf, type VehicleProblem } from '../src/core/optimize/vehicle';
import { solveVehicle, poseFns, CORNER_IDS, type CornerId, type VehicleResult } from '../src/core/vehicle/vehicle';
import { shaftMoment, type AxleShaft } from '../src/core/vehicle/torqueReaction';
import { worldCar } from '../src/core/tests/world';
import { surfaceMap } from '../src/core/tests/surface';

// Round 31, R1: the pickup (a V8 driving a live rear axle on leaf springs through an open differential).
// (Round 47, B11: its ladder frame twists; made rigid here, so only the axle's own reaction is measured.)
const d0 = carProfileDesign('pickup');
const d = { ...d0, vehicle: { ...d0.vehicle, frameStiffness: { text: '0', value: 0 } } };
const { problem } = buildVehicleProblem(d as never);
const geoms = Object.fromEntries(Object.entries(problem.designs).map(([r, x]) => [r, x!.geometry]));
const plain: VehicleProblem = { ...problem, torqueReaction: undefined };
const asm = assembleVehicle(plain, geoms)!;
const shaft: AxleShaft = { finalDrive: 3.73, spin: 'cw', from: 'front', on: 'axle' };
const solve = (p: VehicleProblem, accelG: number) => solveVehicle(vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG }));
const loads = (r: VehicleResult) => Object.fromEntries(CORNER_IDS.map((id) => [id, r.corners[id].tireLoad])) as Record<CornerId, number>;
/** The tires' moment about the car's centre line (N·m, + lifting the left), from each contact's X. */
const rollMoment = (r: VehicleResult, ids: CornerId[]) => ids.reduce((a, id) => a + (r.corners[id].contact.x / 1000) * r.corners[id].tireLoad, 0);

describe('engine torque reaction (round 31, R1)', () => {
  const off = solve(plain, 0.4);
  const on = solve({ ...plain, torqueReaction: { rear: shaft } }, 0.4);
  const wheelTorque = (r: VehicleResult) => (r.corners.RL.driveForce + r.corners.RR.driveForce) * ((r.corners.RL.wheelCenter.y - r.corners.RL.groundY) / 1000);

  it('reports the shaft torque: the wheel torque over the final drive, clockwise turning what it drives −Z', () => {
    expect(off.converged && on.converged).toBe(true);
    expect(off.torqueReaction).toBeUndefined();
    const rx = on.torqueReaction!.rear!;
    const T = wheelTorque(on);
    expect(rx.torque).toBeGreaterThan(500);
    expect(rx.torque).toBeCloseTo(T / 3.73, -1);
    expect(rx.moment).toBeCloseTo(-rx.torque, 6);
    expect(shaftMoment({ ...shaft, spin: 'ccw' }, 100)).toBeCloseTo(100 / 3.73, 9);
  });

  it('a clockwise engine loads the left rear, lightens the right rear, and the front the other way', () => {
    const a = loads(off), b = loads(on);
    expect(b.RL - a.RL).toBeGreaterThan(50);
    expect(b.RR - a.RR).toBeLessThan(-50);
    // The body takes the opposite torque from the engine: its left side lifts, so the front left gets lighter.
    expect(b.FL - a.FL).toBeLessThan(0);
    expect(b.FR - a.FR).toBeGreaterThan(0);
    // Counter-clockwise: the other way round.
    const ccw = loads(solve({ ...plain, torqueReaction: { rear: { ...shaft, spin: 'ccw' } } }, 0.4));
    expect(ccw.RL - a.RL).toBeLessThan(-50);
    expect(ccw.RR - a.RR).toBeGreaterThan(50);
  });

  it('is inside the car: the tires as a whole carry no more moment, the rear its share of the shaft moment', () => {
    const M = on.torqueReaction!.rear!.moment;
    const dRear = rollMoment(on, ['RL', 'RR']) - rollMoment(off, ['RL', 'RR']);
    const dFront = rollMoment(on, ['FL', 'FR']) - rollMoment(off, ['FL', 'FR']);
    // The ground answers the housing's moment at the rear and the body's at the front: equal and opposite, but for the
    // weight moved sideways as the body leans (its CG over a little).
    const cgX = (r: VehicleResult) => poseFns(r.pose).point(r.sprungCg).x / 1000;
    const lean = on.sprungMass * 9.80665 * (cgX(on) - cgX(off));
    expect(Math.abs(lean)).toBeLessThan(0.15 * Math.abs(M));
    expect(Math.abs(dRear + dFront - lean)).toBeLessThan(0.03 * Math.abs(M));
    // The rear tires answer −M times the front's share of the roll stiffness (between none and all of it).
    expect(-dRear / M).toBeGreaterThan(0.2);
    expect(-dRear / M).toBeLessThan(1);
  });

  it('with a much stiffer front, nearly all of it goes through the rear tires', () => {
    const stiff: VehicleProblem = { ...plain, shared: { ...plain.shared, front: { ...plain.shared.front, antiRollBar: { kind: 'wheelRate', rate: 2000 } } } };
    const asm2 = assembleVehicle(stiff, geoms)!;
    const at = (p: VehicleProblem) => solveVehicle(vehicleInputOf(p, asm2, { lateralG: 0, brakingG: 0, accelG: 0.4 }));
    const a = at(stiff), b = at({ ...stiff, torqueReaction: { rear: shaft } });
    const M = b.torqueReaction!.rear!.moment;
    const share = -(rollMoment(b, ['RL', 'RR']) - rollMoment(a, ['RL', 'RR'])) / M;
    const softShare = -(rollMoment(on, ['RL', 'RR']) - rollMoment(off, ['RL', 'RR'])) / on.torqueReaction!.rear!.moment;
    expect(share).toBeGreaterThan(0.75);
    expect(share).toBeGreaterThan(softShare);
  });

  it('a differential on the frame turns nothing on a rigid car; no drive, no reaction', () => {
    const frame = loads(solve({ ...plain, torqueReaction: { rear: { ...shaft, on: 'frame' } } }, 0.4));
    const a = loads(off);
    for (const id of CORNER_IDS) expect(frame[id]).toBeCloseTo(a[id], 6);
    const coast = solve({ ...plain, torqueReaction: { rear: shaft } }, 0);
    const still = loads(solve(plain, 0));
    for (const id of CORNER_IDS) expect(coast.corners[id].tireLoad).toBeCloseTo(still[id], 6);
  });

  it('over time the same: a launch loads the left rear and lightens the right as the steady solve says', () => {
    const FLAT = surfaceMap([{ distance: 200, path: 'straight', radius: 0, grade: 0, bank: 0 }]);
    const push = 3200; // N at each rear tire
    const drive = { drive: { RL: push, RR: push } };
    const split = (p: VehicleProblem) => {
      const car = worldCar(p, asm, FLAT);
      const st = car.place(5);
      let sum = 0, n = 0;
      for (let i = 0; i < 900; i++) {
        const e = car.step(st, 0.002, drive);
        if (i >= 600) { sum += e.tires.RL.load - e.tires.RR.load; n++; }
      }
      return sum / n;
    };
    const dWorld = split({ ...plain, torqueReaction: { rear: shaft } }) - split(plain);
    // The steady solve at the acceleration that push gives (the air and the rolling taken off at these low speeds aside).
    const g = (2 * push) / (plain.mass * 9.80665);
    const a = solve(plain, g), b = solve({ ...plain, torqueReaction: { rear: shaft } }, g);
    const dSteady = (b.corners.RL.tireLoad - b.corners.RR.tireLoad) - (a.corners.RL.tireLoad - a.corners.RR.tireLoad);
    expect(dSteady).toBeGreaterThan(100);
    expect(dWorld / dSteady).toBeGreaterThan(0.8);
    expect(dWorld / dSteady).toBeLessThan(1.2);
  });
});
