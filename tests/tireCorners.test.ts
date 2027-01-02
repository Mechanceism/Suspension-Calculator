// Round 16, R6a: a tire grip model per corner (its own .tir file or the simple coefficients, else its axle's).
// Round 24, W13: as Tire model nodes, each wired to the corners that have it.
import { describe, it, expect, beforeEach } from 'vitest';
import { parseTir, assembleVehicle, lateralLimit, parseTireSize, type TireForceModel, type VehicleProblem } from '../src/core';
import { DEFAULT_MF } from '../src/core/tire/magicFormula';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { defaultDesign, useApp, pickDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem, tireGripFor, tireGripForCorner } from '../src/app/optimizer';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { withTire } from '../src/app/tireChoice';
import { tireOf, MAIN_TIRE } from '../src/app/tireNodes';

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

  // Round 24, W13: a corner's model is its Tire model node's; one corner's own is a node of its own.
  it('a corner uses its Tire model node\'s model', () => {
    const m = tir();
    st().setTireFile(m, 'both');
    expect(st().tires).toHaveLength(1);
    expect(tireGripForCorner(st(), 'FR')).toBe(m);
    // FR on the simple model: split off onto a node of its own.
    st().setTireFile(null, 'FR');
    expect(st().tires.map((t) => t.corners)).toEqual([['FL', 'RL', 'RR'], ['FR']]);
    expect(tireGripForCorner(st(), 'FR')).toEqual(tireGripFor({ ...st(), tires: [{ ...st().tires[0]!, file: null }] }, 'front'));
    expect(tireGripForCorner(st(), 'FL')).toBe(m);
    // The rear on the simple model: off the first node too (onto one of their own).
    st().setTireFile(null, 'rear');
    expect(tireGripForCorner(st(), 'RR')).not.toBe(m);
    expect(tireGripForCorner(st(), 'FL')).toBe(m);
    // The grip scale of a node's file changes only that node's.
    st().setTireFile(m, 'RR');
    const rr = tireOf(st().tires, 'RR');
    st().setTireScale('LMUY', 0.7, rr.id);
    expect(tireOf(st().tires, 'RR').file!.p.LMUY).toBe(0.7);
    expect(tireOf(st().tires, 'FL').file!.p.LMUY ?? 1).toBe(1);
    // Each node its own simple coefficients.
    const fr = tireOf(st().tires, 'FR');
    st().setTireGripField(fr.id, 'pDy1', '0.8');
    expect(tireOf(st().tires, 'FR').grip.pDy1.value).toBe(0.8);
    expect(tireOf(st().tires, 'RL').grip.pDy1.value).toBe(defaultDesign().tires[0]!.grip.pDy1.value); // (the FSAE car's own, round 47 B11)
  });

  it('wires corners to nodes, one tire each; an unwired corner has the first node\'s', () => {
    const id = st().addTireNode();
    expect(st().tires.find((t) => t.id === id)!.corners).toEqual([]);
    st().wireTireCorner('RL', id);
    st().wireTireCorner('RR', id);
    expect(st().tires.map((t) => t.corners)).toEqual([['FL', 'FR'], ['RL', 'RR']]);
    st().wireTireCorner('RR', null);
    expect(tireOf(st().tires, 'RR').id).toBe(MAIN_TIRE);
    // Taken out: its corners have the first's tire; the last node stays.
    st().removeTireNode(id);
    expect(st().tires).toHaveLength(1);
    expect(tireOf(st().tires, 'RL').id).toBe(MAIN_TIRE);
    st().removeTireNode(MAIN_TIRE);
    expect(st().tires).toHaveLength(1);
  });

  it('goes into the whole-car problem per corner only when the corners differ', () => {
    expect(buildVehicleProblem(st()).problem.tireGripCorners).toBeUndefined();
    expect(buildVehicleProblem(st()).problem.tireGripRear).toBeUndefined();
    st().setTireFile(tir(), 'FR');
    const p = buildVehicleProblem(st()).problem;
    expect(Object.keys(p.tireGripCorners!)).toEqual(['FL', 'FR', 'RL', 'RR']);
    expect(p.tireGripCorners!.FR).toBe(tireOf(st().tires, 'FR').file);
    expect(p.tireGripCorners!.FL).toBe(p.tireGrip);
    // The grip against temperature: per axle, and FR's own where it differs.
    st().setTireNode(MAIN_TIRE, { compound: 'street' });
    st().setTireNode(tireOf(st().tires, 'FR').id, { compound: 'slick' });
    const q = buildVehicleProblem(st()).problem;
    expect(q.tireCompound).toEqual({ front: 'street', rear: 'street' });
    expect(q.tireCompoundCorners).toEqual({ FR: 'slick' });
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
    expect(asm.corners.find((c) => c.id === 'FR')!.tire.grip).toEqual(weak);
    expect(asm.corners.find((c) => c.id === 'RL')!.tire.grip).toBeUndefined();
    expect(lateralLimit(p, asm)!.g).toBeLessThan(plain - 0.05);
  });

  it('is saved, read back, and approximated with its axle\'s new size', () => {
    const m = tir();
    st().setTireFile(m, 'FR');
    st().setTireNode(tireOf(st().tires, 'FR').id, { compound: 'slick' });
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'P')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    const r = importProject(file);
    expect(r.warnings).toEqual([]);
    expect(r.design.tires.map((t) => [t.id, t.corners, t.file?.fnomin ?? null, t.compound])).toEqual([[MAIN_TIRE, ['FL', 'RL', 'RR'], null, 'none'], ['tire-2', ['FR'], m.fnomin, 'slick']]);
    // The front resized: FR's file is approximated; the simple tires stay.
    const z = parseTireSize('245/45R17')!;
    const w = withTire(st(), 'front', '245/45R17', z);
    expect(tireOf(w.patch.tires!, 'FR').file!.fnomin).not.toBe(m.fnomin);
    expect(tireOf(w.patch.tires!, 'FL').file).toBeNull();
    expect(withTire(st(), 'rear', '245/45R17', z).patch.tires).toBeUndefined();
  });

  it('an older file\'s tires are made into Tire model nodes', () => {
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'P')));
    delete file.tires;
    const front = { name: 'front.tir', fittyp: 61, version: '6.1', fnomin: 4000, nompres: 0, p: { PDY1: 1.1 } };
    const own = { ...front, name: 'fr.tir', p: { PDY1: 0.9 } };
    Object.assign(file, {
      formatVersion: 88, tireGrip: { pDy1: { text: '1.3', value: 1.3 } }, tireFile: front, tireFileRear: 'simple',
      tireFileCorners: { FR: own }, tireCompound: { front: 'slick', rear: 'none' },
    });
    const r = importProject(file);
    expect(r.warnings).toEqual(Array.from({ length: FORMAT_VERSION - 88 }, (_, i) => `Upgraded from file format ${i + 88} to ${i + 89}.`));
    expect(r.design.tires.map((t) => [t.corners, t.file?.name ?? null, t.compound])).toEqual([
      [['FL'], 'front.tir', 'slick'], [['FR'], 'fr.tir', 'slick'], [['RL', 'RR'], null, 'none'],
    ]);
    // Every node with the file's simple coefficients (the rest the generic ones).
    expect(r.design.tires.every((t) => t.grip.pDy1.value === 1.3)).toBe(true);
    expect(r.design.tires[0]!.grip.pKy1.value).toBe(DEFAULT_MF.pKy1);
    // The same tire front and rear, no compound: one node on every corner.
    const plain = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'P')));
    delete plain.tires;
    plain.formatVersion = 88;
    expect(importProject(plain).design.tires.map((t) => t.corners)).toEqual([['FL', 'FR', 'RL', 'RR']]);
  });
});
