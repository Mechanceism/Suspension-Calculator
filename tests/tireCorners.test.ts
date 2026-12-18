// Round 16, R6a: a tire grip model per corner (its own .tir file or the simple coefficients, else its axle's).
import { describe, it, expect, beforeEach } from 'vitest';
import { parseTir, assembleVehicle, lateralLimit, parseTireSize, type TireForceModel, type VehicleProblem } from '../src/core';
import { DEFAULT_MF } from '../src/core/tire/magicFormula';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { defaultDesign, useApp, pickDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem, tireGripFor, tireGripForCorner } from '../src/app/optimizer';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { withTire } from '../src/app/tireChoice';

const TIR = `[MDI_HEADER]
FILE_TYPE = 'tir'
[UNITS]
LENGTH = 'meter'
FORCE = 'newton'
[MODEL]
FITTYP = 61
[DIMENSION]
UNLOADED_RADIUS = 0.317
WIDTH = 0.225
RIM_RADIUS = 0.2159
[VERTICAL]
FNOMIN = 4000
[LATERAL_COEFFICIENTS]
PCY1 = 1.3
PDY1 = 1.1
PKY1 = 20
PKY2 = 1.8
[LONGITUDINAL_COEFFICIENTS]
PCX1 = 1.6
PDX1 = 1.2
PKX1 = 25
`;
const tir = () => parseTir(TIR, 'race.tir').model!;
const st = () => useApp.getState();

describe('a tire grip model per corner', () => {
  beforeEach(() => useApp.setState({ ...defaultDesign() } as Partial<AppState>));

  it('a corner uses its own model, else its axle\'s', () => {
    const m = tir();
    useApp.setState({ tireFile: m });
    expect(tireGripForCorner(st(), 'FR')).toBe(m);
    st().setCornerTireFile('FR', 'simple');
    expect(tireGripForCorner(st(), 'FR')).toEqual(tireGripFor({ ...st(), tireFile: null }, 'front'));
    expect(tireGripForCorner(st(), 'FL')).toBe(m);
    st().setCornerTireFile('RR', m);
    useApp.setState({ tireFileRear: 'simple' });
    expect(tireGripForCorner(st(), 'RR')).toBe(m);
    expect(tireGripForCorner(st(), 'RL')).not.toBe(m);
    // The grip scale of a corner's own file changes only that corner's.
    st().setTireScale('LMUY', 0.7, 'RR');
    expect((st().tireFileCorners.RR as typeof m).p.LMUY).toBe(0.7);
    expect(st().tireFile!.p.LMUY ?? 1).toBe(1);
    st().setCornerTireFile('FR', null);
    expect(Object.keys(st().tireFileCorners)).toEqual(['RR']);
  });

  it('goes into the whole-car problem only when a corner has its own', () => {
    expect(buildVehicleProblem(st()).problem.tireGripCorners).toBeUndefined();
    st().setCornerTireFile('FR', tir());
    const p = buildVehicleProblem(st()).problem;
    expect(Object.keys(p.tireGripCorners!)).toEqual(['FR']);
    expect(p.tireGripCorners!.FR).toBe(st().tireFileCorners.FR);
  });

  it('a corner with less grip lowers the cornering limit', () => {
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
      cases: { lateralG: 1, brakingG: 0, accelG: 0 }, goals: [], variables: [], tireGrip: DEFAULT_MF,
    };
    const geoms = { FL: geom, RL: geom };
    const plain = lateralLimit(base, assembleVehicle(base, geoms)!)!.g;
    const weak = { ...DEFAULT_MF, pDy1: 0.7 };
    const p: VehicleProblem = { ...base, tireGripCorners: { FR: weak, FL: weak } };
    const asm = assembleVehicle(p, geoms)!;
    expect(asm.corners.find((c) => c.id === 'FR')!.tire.grip).toBe(weak);
    expect(asm.corners.find((c) => c.id === 'RL')!.tire.grip).toBeUndefined();
    expect(lateralLimit(p, asm)!.g).toBeLessThan(plain - 0.05);
  });

  it('is saved, read back, and approximated with its axle\'s new size', () => {
    const m = tir();
    st().setCornerTireFile('FR', m);
    st().setCornerTireFile('RL', 'simple');
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'P')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    const r = importProject(file);
    expect(r.warnings).toEqual([]);
    expect(r.design.tireFileCorners.RL).toBe('simple');
    expect((r.design.tireFileCorners.FR as typeof m).fnomin).toBe(m.fnomin);
    // An older file: none.
    delete file.tireFileCorners;
    expect(importProject(file).design.tireFileCorners).toEqual({});
    // The front resized: FR's own file is approximated; the rear's 'simple' stays.
    const z = parseTireSize('245/45R17')!;
    const w = withTire(st(), 'front', '245/45R17', z);
    expect((w.patch.tireFileCorners!.FR as typeof m).fnomin).not.toBe(m.fnomin);
    expect(w.patch.tireFileCorners!.RL).toBe('simple');
    expect(withTire(st(), 'rear', '245/45R17', z).patch.tireFileCorners).toBeUndefined();
  });
});
