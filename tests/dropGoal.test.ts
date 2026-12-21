/** Round 16, R4b: the Survives-a-drop goal (the energy estimate, its calibration, and the real drop check). */
import { describe, it, expect } from 'vitest';
import { assembleVehicle, vehicleInputOf, solveVehicle, evaluateVehicle, vehicleGoalValue, VEHICLE_GOAL_META } from '../src/core';
import { springForce } from '../src/core/suspension/spring';
import { springEnergy, dropEnergy, calibrationFor } from '../src/core/vehicle/dropEnergy';
import { dropCheck, dropCheckText, dropCalibrationOf } from '../src/core/tests/drop';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { newRow } from '../src/app/goalList';
import { slow } from './slow';

const G = 9.80665;

function car(edit?: (d: ReturnType<typeof defaultDesign>) => void) {
  const d = defaultDesign();
  d.vehicleOptimizer.goals = [newRow('drop')];
  edit?.(d);
  const p = buildVehicleProblem(d as AppState).problem;
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
  const asm = assembleVehicle(p, geoms)!;
  const input = vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 });
  return { p, geoms, input, rest: solveVehicle(input) };
}

describe('springEnergy', () => {
  it('is the integral of the spring and bump stop force', () => {
    const s = { rate: 40, freeLength: 400, bumpStopLength: 300, bumpStopRate: 200 };
    for (const L of [420, 380, 310, 290, 260]) {
      // ∫ from L to the free length of F dL (trapezoids).
      let e = 0;
      const n = 2000;
      for (let i = 0; i < n; i++) {
        const a = L + ((400 - L) * i) / n, b = L + ((400 - L) * (i + 1)) / n;
        e += ((springForce(s, a) + springForce(s, b)) / 2) * (b - a);
      }
      expect(springEnergy(s, L)).toBeCloseTo(Math.max(0, e), 0);
    }
  });
  it('has no bump stop term without one', () => {
    expect(springEnergy({ rate: 10, freeLength: 100 }, 80)).toBeCloseTo(0.5 * 10 * 400, 9);
  });
});

describe('dropEnergy', () => {
  it('is the energy to full bump against the weight falling the drop and the sink', () => {
    const { input, rest } = car();
    const e = dropEnergy(input, rest)!;
    expect(e.energy).toBeGreaterThan(0);
    expect(e.sink).toBeGreaterThan(0);
    expect(e.height).toBeCloseTo(e.energy / (input.totalMass * G) - e.sink / 1000, 9);
    const sum = Object.values(e.corners).reduce((a, c) => a + c.energy, 0);
    expect(sum).toBeCloseTo(e.energy, 9);
    // The calibration scales the energy, not the sink.
    const e2 = dropEnergy(input, rest, 2)!;
    expect(e2.height).toBeCloseTo((2 * e.energy) / (input.totalMass * G) - e.sink / 1000, 9);
  });
  it('grows with the bump travel', () => {
    const a = car(), b = car((d) => { d.bump = d.bump * 1.4; });
    expect(dropEnergy(b.input, b.rest)!.energy).toBeGreaterThan(dropEnergy(a.input, a.rest)!.energy);
  });
  it('calibrationFor matches a real height, within 1–10', () => {
    const { input, rest } = car();
    const e = dropEnergy(input, rest)!;
    const k = calibrationFor(e, 0.2, input.totalMass)!;
    expect(dropEnergy(input, rest, k)!.height).toBeCloseTo(0.2, 9);
    expect(calibrationFor(e, -1, input.totalMass)).toBe(1);
    expect(calibrationFor(e, 1e3, input.totalMass)).toBe(10);
    expect(calibrationFor({ ...e, energy: 0 }, 0.2, input.totalMass)).toBeNull();
  });
});

describe('the drop goal', () => {
  it('is only worked out when a goal asks, calibrated by the problem', () => {
    const { p, geoms } = car();
    const e = evaluateVehicle(p, geoms)!;
    expect(VEHICLE_GOAL_META.drop.uses).toBe('drop');
    expect(vehicleGoalValue('drop', p, e)).toBeCloseTo(e.drop!.height, 12);
    const none = evaluateVehicle({ ...p, goals: [] }, geoms)!;
    expect(none.drop).toBeUndefined();
    expect(vehicleGoalValue('drop', p, none)).toBeNull();
    const k2 = evaluateVehicle({ ...p, dropCalibration: 2 }, geoms)!;
    expect(k2.drop!.height).toBeGreaterThan(e.drop!.height);
  });
  it('the calibration makes the start read its real drop height', () => {
    const { p, geoms } = car();
    const cal = dropCalibrationOf(p, geoms)!;
    expect(cal.real).toBeGreaterThan(0.1);
    expect(cal.k).toBeGreaterThan(1);
    expect(cal.k).toBeLessThan(10);
    const e = evaluateVehicle({ ...p, dropCalibration: cal.k }, geoms)!;
    expect(e.drop!.height).toBeCloseTo(cal.real, 6);
  }, slow(60000));
  it('the real drop check passes low and fails high', () => {
    const { p, geoms } = car();
    const lo = dropCheck(p, geoms, 0.1), hi = dropCheck(p, geoms, 1.0);
    expect(lo.passes).toBe(true);
    expect(lo.used).toBeGreaterThan(0);
    expect(lo.used).toBeLessThan(1);
    expect(dropCheckText(lo)).toMatch(/^passes \(\d+ % of the limits/);
    expect(hi.passes).toBe(false);
    expect(dropCheckText(hi)).toMatch(/^fails/);
    expect(dropCheckText({ height: 1, passes: false, used: NaN, outcome: null, why: 'x' })).toBe('not driven: x');
  }, slow(60000));
});
