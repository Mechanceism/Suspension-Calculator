// Round 16, R6b: a ride height per corner (an offset from its axle's): cross weight.
import { describe, it, expect, beforeEach } from 'vitest';
import { assembleVehicle, solveCase, cornerRideHeight, type TireForceModel, type VehicleProblem } from '../src/core';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { defaultDesign, useApp, pickDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { serializeProject, importProject } from '../src/app/project';
import { crossWeight } from '../src/app/resultRows';
import { setCornerRide } from '../src/app/panels/RideHeightPanel';

const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12 };
const NONE = { antiRollBar: { kind: 'none' as const }, heaveSpring: { kind: 'none' as const } };
const base: VehicleProblem = {
  designs: { FL: des, RL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'RL', RR: 'RL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: NONE, rear: NONE }, dropLinks: { front: null, rear: null }, droop: 50, bump: 50,
  cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
};
const geoms = { FL: geom, RL: geom };
const rest = (p: VehicleProblem) => solveCase(p, assembleVehicle(p, geoms)!, { name: 'rest', kind: 'lateral', g: 0, lateralG: 0, brakingG: 0, accelG: 0 })!.result;
const st = () => useApp.getState();

describe('a ride height per corner', () => {
  beforeEach(() => useApp.setState({ ...defaultDesign() } as Partial<AppState>));

  it('a corner\'s target is its axle\'s plus its own offset; none without an axle value', () => {
    expect(cornerRideHeight({ front: 100, rear: 110, corners: { FR: 5 } }, 'FR')).toBe(105);
    expect(cornerRideHeight({ front: 100, rear: 110, corners: { FR: 5 } }, 'RR')).toBe(110);
    expect(cornerRideHeight({ rear: 110, corners: { FR: 5 } }, 'FR')).toBeUndefined();
  });

  it('a corner set higher puts weight on its diagonal (cross weight)', () => {
    const p0: VehicleProblem = { ...base, rideHeight: { front: 100, rear: 100 } };
    // The axles where the car rests by itself, so only the offset differs.
    const r0 = rest(p0);
    const cw0 = crossWeight(r0)!;
    expect(cw0).toBeCloseTo(50, 1);
    const r1 = rest({ ...p0, rideHeight: { ...p0.rideHeight, corners: { FL: 6 } } });
    const cw1 = crossWeight(r1)!;
    expect(cw1).toBeGreaterThan(cw0 + 0.5);
    // Lower instead: less.
    expect(crossWeight(rest({ ...p0, rideHeight: { ...p0.rideHeight, corners: { FL: -6 } } }))!).toBeLessThan(cw0 - 0.5);
    // The total load is the same.
    const sum = (r: typeof r0) => r.corners.FL.tireLoad + r.corners.FR.tireLoad + r.corners.RL.tireLoad + r.corners.RR.tireLoad;
    expect(sum(r1)).toBeCloseTo(sum(r0), 0);
  });

  it('goes into the whole-car problem (non-zero offsets, with the axles on), saved and read back', () => {
    setCornerRide('RR', '4');
    expect(buildVehicleProblem(st()).problem.rideHeight).toBeUndefined(); // ride height not set: the design position
    useApp.setState({ rideHeight: { ...st().rideHeight, on: true } });
    setCornerRide('FL', '0');
    expect(buildVehicleProblem(st()).problem.rideHeight).toEqual({ front: 100, rear: 100, corners: { RR: 4 } });
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'P')));
    const r = importProject(file);
    expect(r.warnings).toEqual([]);
    expect(r.design.rideHeight.corners).toEqual({ RR: { text: '4', value: 4 }, FL: { text: '0', value: 0 } });
    setCornerRide('RR', null);
    expect(Object.keys(st().rideHeight.corners!)).toEqual(['FL']);
    delete file.rideHeight.corners;
    expect(importProject(file).design.rideHeight.corners).toBeUndefined();
  });
});
