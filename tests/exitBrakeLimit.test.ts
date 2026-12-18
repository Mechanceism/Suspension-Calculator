/** Round 16, R5b: the power-on exit case and the cornering limit while braking. */
import { describe, it, expect } from 'vitest';
import {
  evaluateVehicle, vehicleGoalValue, assembleVehicle, solveCase, lateralLimit, caseList, LIMIT_BRAKING_G, VEHICLE_GOAL_META,
  type TireForceModel, type VehicleProblem,
} from '../src/core';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { serializeProject, importProject } from '../src/app/project';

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
  cases: { lateralG: 1, brakingG: 0, accelG: 0 },
  goals: [], variables: [],
};
const geoms = { FL: geom, RL: geom };

describe('power-on exit case', () => {
  it('is a fixed case when both g are set, with its weight', () => {
    const p: VehicleProblem = { ...base, cases: { ...base.cases, exit: { lateralG: 0.6, accelG: 0.3 }, weights: { exit: 2 } } };
    const c = caseList(p).find((x) => x.kind === 'exit')!;
    expect(c).toMatchObject({ name: 'exit', lateralG: 0.6, accelG: 0.3, brakingG: 0, weight: 2 });
    expect(c.g).toBeCloseTo(Math.hypot(0.6, 0.3), 12);
    expect(caseList({ ...base, cases: { ...base.cases, exit: { lateralG: 0.6, accelG: 0 } } }).some((x) => x.kind === 'exit')).toBe(false);
  });
  it('moves load to the rear compared with the same turn coasting', () => {
    const p: VehicleProblem = { ...base, cases: { ...base.cases, exit: { lateralG: 0.6, accelG: 0.3 } } };
    const asm = assembleVehicle(p, geoms)!;
    const exit = solveCase(p, asm, caseList(p).find((x) => x.kind === 'exit')!)!;
    const coast = solveCase(p, asm, { name: 'c', kind: 'lateral', g: 0.6, lateralG: 0.6, brakingG: 0, accelG: 0 })!;
    const rear = (e: typeof exit) => e.result.corners.RL.tireLoad + e.result.corners.RR.tireLoad;
    expect(rear(exit)).toBeGreaterThan(rear(coast) + 50);
    // It counts in the averaged goals.
    const e = evaluateVehicle(p, geoms)!;
    expect(e.cases.map((x) => x.name)).toContain('exit');
  });
});

describe('cornering limit while braking', () => {
  it('is lower than the plain limit, and 0 when the braking alone takes the grip', () => {
    const asm = assembleVehicle(base, geoms)!;
    const plain = lateralLimit(base, asm)!;
    const braking = lateralLimit(base, asm, undefined, 0.5)!;
    expect(braking.g).toBeGreaterThan(0.2);
    expect(braking.g).toBeLessThan(plain.g);
    const at = solveCase(base, asm, { name: 'x', kind: 'lateral', g: braking.g, lateralG: braking.g, brakingG: 0.5, accelG: 0 })!;
    expect(Math.max(at.result.grip!.axles.front, at.result.grip!.axles.rear)).toBeCloseTo(1, 2);
    expect(lateralLimit(base, asm, undefined, 1.5)!.g).toBe(0);
  });
  it('is the goal\'s value, at the problem\'s braking g (0.5 g by default), only when asked', () => {
    expect(LIMIT_BRAKING_G).toBe(0.5);
    expect(VEHICLE_GOAL_META.brakingLimit.maximize).toBe(true);
    const p: VehicleProblem = { ...base, goals: [{ kind: 'brakingLimit', target: 0, weight: 1 }] };
    const e = evaluateVehicle(p, geoms)!;
    expect(e.limit).toBeUndefined();
    const asm = assembleVehicle(p, geoms)!;
    expect(vehicleGoalValue('brakingLimit', p, e)).toBeCloseTo(lateralLimit(p, asm, undefined, 0.5)!.g, 3);
    const harder = evaluateVehicle({ ...p, limitBrakingG: 0.8 }, geoms)!;
    expect(harder.brakeLimit!.g).toBeLessThan(e.brakeLimit!.g);
    expect(evaluateVehicle(base, geoms)!.brakeLimit).toBeUndefined();
  });
});

describe('in the app', () => {
  it('builds the exit case and the limit\'s braking g from the load-case fields, and saves them', () => {
    const d = defaultDesign();
    const f = (v: number) => ({ text: String(v), value: v });
    d.vehicleOptimizer = { ...d.vehicleOptimizer, exitLatG: f(0.7), exitAccelG: f(0.25), combinedLatG: f(0), combinedBrakeG: f(0.6), caseWeights: { exit: 3 } };
    const p = buildVehicleProblem(d as AppState).problem;
    expect(p.cases.exit).toEqual({ lateralG: 0.7, accelG: 0.25 });
    expect(p.limitBrakingG).toBe(0.6);
    expect(caseList(p).some((c) => c.kind === 'combined')).toBe(false);
    const o = importProject(JSON.parse(JSON.stringify(serializeProject(d, 'X')))).design.vehicleOptimizer;
    expect(o.exitLatG?.value).toBe(0.7);
    expect(o.exitAccelG?.value).toBe(0.25);
    expect(o.caseWeights?.exit).toBe(3);
  });
});
