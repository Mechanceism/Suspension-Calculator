// Round 27, P6: what sits at Fusion's or Blender's origin (the middle of the wheelbase, an axle, the CG or a hardpoint;
// on the ground, at the frame bottom or at its own height; on the centerline or not).
import { describe, it, expect, beforeEach } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { defaultPlacement, readPlacement, refOrigin, DEFAULT_REF, isDefaultPlacement, type Placement, type PlaceRef } from '../src/app/placement';
import { placedModel, groundOf, carPoints, placementText, placementOf } from '../src/app/cadExport';
import { blenderFrame } from '../src/app/blenderExport';
import { serializeProject, importProject } from '../src/app/project';

const st = () => useApp.getState();
const pt = (m: ReturnType<typeof placedModel>, n: string) => m.points.find((p) => p.name === n)!.p;
const car = (n: string) => carPoints(st()).find((p) => p.name === n)!.p;
const ref = (r: Partial<PlaceRef>, t: 'fusion' | 'blender' = 'fusion', more: Partial<Placement> = {}) =>
  st().setPlacement(t, { ...defaultPlacement(t), ...more, ref: { ...DEFAULT_REF, ...r } });
const setWheelbase = (wb: number) => useApp.setState({ vehicle: { ...st().vehicle, wheelbase: { text: String(wb), value: wb } } });
const near = (a: number[], b: number[], tol = 1e-9) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, -Math.log10(tol)));

describe('the placement\'s reference', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined }); });

  it('by default: the middle of the wheelbase on the ground, as before', () => {
    const m = placedModel(st(), 'fusion');
    near(m.frame.origin, [0, groundOf(st()), -st().vehicle.wheelbase.value / 2]);
    expect(isDefaultPlacement(placementOf(st(), 'fusion'), 'fusion')).toBe(true);
  });

  it('the middle: a longer wheelbase moves the front and the rear half each (what Fusion showed)', () => {
    const a = placedModel(st(), 'fusion');
    setWheelbase(st().vehicle.wheelbase.value + 100);
    const b = placedModel(st(), 'fusion');
    // (Z up, facing −Y: Fusion's Y is backward.)
    expect(pt(b, 'FL_LCA_Fwd')[1] - pt(a, 'FL_LCA_Fwd')[1]).toBeCloseTo(-50, 6);
    expect(pt(b, 'RL_LCA_Fwd')[1] - pt(a, 'RL_LCA_Fwd')[1]).toBeCloseTo(50, 6);
  });

  it('the front axle: a longer wheelbase moves only the rear', () => {
    ref({ at: 'front' });
    const a = placedModel(st(), 'fusion');
    setWheelbase(st().vehicle.wheelbase.value + 100);
    const b = placedModel(st(), 'fusion');
    near(pt(b, 'FL_LCA_Fwd'), pt(a, 'FL_LCA_Fwd'));
    near(pt(b, 'FR_Hub_Ctr'), pt(a, 'FR_Hub_Ctr'));
    expect(pt(b, 'RL_LCA_Fwd')[1] - pt(a, 'RL_LCA_Fwd')[1]).toBeCloseTo(100, 6);
    // On the ground: the front axle's contact patches at Fusion's Z 0.
    near(b.frame.origin, [0, groundOf(st()), 0]);
  });

  it('the rear axle; and at the frame bottom, or at the wheel centers', () => {
    ref({ at: 'rear', height: 'frame' });
    near(placedModel(st(), 'fusion').frame.origin, [0, 0, -st().vehicle.wheelbase.value]);
    ref({ at: 'rear', height: 'own' });
    const hubs = (car('RL_Hub_Ctr')[1] + car('RR_Hub_Ctr')[1]) / 2;
    const m = placedModel(st(), 'fusion');
    near(m.frame.origin, [0, hubs, -st().vehicle.wheelbase.value]);
    expect(pt(m, 'RL_Hub_Ctr')[2]).toBeCloseTo(car('RL_Hub_Ctr')[1] - hubs, 6);
  });

  it('a hardpoint: it sits at the origin (its own side, its own height), and moving it moves the whole car', () => {
    ref({ at: 'point', point: 'FL_LCA_Fwd', height: 'own', center: false });
    let m = placedModel(st(), 'fusion');
    near(pt(m, 'FL_LCA_Fwd'), [0, 0, 0]);
    // On the centerline: only its side kept (Fusion's X is the car's left, Z up, facing −Y).
    ref({ at: 'point', point: 'FL_LCA_Fwd', height: 'own', center: true });
    m = placedModel(st(), 'fusion');
    near(pt(m, 'FL_LCA_Fwd'), [car('FL_LCA_Fwd')[0], 0, 0]);
    // Dropped to the ground.
    ref({ at: 'point', point: 'FL_LCA_Fwd', height: 'ground', center: true });
    m = placedModel(st(), 'fusion');
    near(pt(m, 'FL_LCA_Fwd'), [car('FL_LCA_Fwd')[0], 0, car('FL_LCA_Fwd')[1] - groundOf(st())]);
  });

  it('a rear hardpoint: the rear points stay still when the wheelbase changes, the front ones move', () => {
    ref({ at: 'point', point: 'RL_UCA_Out', height: 'frame', center: true });
    const a = placedModel(st(), 'fusion');
    setWheelbase(st().vehicle.wheelbase.value - 250);
    const b = placedModel(st(), 'fusion');
    near(pt(b, 'RR_LCA_Aft'), pt(a, 'RR_LCA_Aft'));
    expect(pt(b, 'FL_LCA_Fwd')[1] - pt(a, 'FL_LCA_Fwd')[1]).toBeCloseTo(250, 6);
  });

  it('a hardpoint the design hasn\'t got: the middle (and said)', () => {
    ref({ at: 'point', point: 'FL_Nope', height: 'ground' });
    near(placedModel(st(), 'fusion').frame.origin, [0, groundOf(st()), -st().vehicle.wheelbase.value / 2]);
    expect(placementText(placementOf(st(), 'fusion'), placedModel(st(), 'fusion'))).toContain('FL_Nope isn\'t in the design');
  });

  it('the CG: along the car at its Z, on the centerline unless not', () => {
    useApp.setState({ vehicle: { ...st().vehicle, cgX: { text: '12', value: 12 } } });
    ref({ at: 'cg', height: 'own', center: false });
    const v = st().vehicle;
    near(placedModel(st(), 'fusion').frame.origin, [12, groundOf(st()) + v.cgY.value, v.cgZ.value]);
    ref({ at: 'cg', height: 'ground', center: true });
    near(placedModel(st(), 'fusion').frame.origin, [0, groundOf(st()), v.cgZ.value]);
  });

  it('refOrigin alone', () => {
    const k = { ground: -300, wheelbase: 2000, cg: [5, 100, -900] as [number, number, number], axleY: { front: -10, rear: -20 }, point: [400, 50, -1900] as [number, number, number] };
    expect(refOrigin({ ...DEFAULT_REF }, k)).toEqual([0, -300, -1000]);
    expect(refOrigin({ ...DEFAULT_REF, height: 'own' }, k)).toEqual([0, -15, -1000]);
    expect(refOrigin({ at: 'point', point: 'x', height: 'own', center: false }, k)).toEqual([400, 50, -1900]);
    expect(refOrigin({ at: 'point', point: 'x', height: 'frame', center: true }, { ...k, point: null })).toEqual([0, 0, -1000]);
  });

  it('read from a saved project; one saved before the reference reads as the middle', () => {
    expect(readPlacement({ frame: 'zUp', forward: '-Y', move: [0, 0, 0], rotate: [0, 0, 0], mirror: [false, false, false] }, 'fusion')!.ref).toEqual(DEFAULT_REF);
    expect(readPlacement({ frame: 'zUp', ref: { at: 'bogus', height: 'up', center: 3 } }, 'fusion')!.ref).toEqual(DEFAULT_REF);
    ref({ at: 'point', point: 'RR_TR_In', height: 'frame', center: false }, 'blender');
    const saved = JSON.parse(JSON.stringify(serializeProject(st(), 'Car')));
    useApp.setState({ placement: undefined });
    expect(importProject(saved).design.placement?.blender?.ref).toEqual({ at: 'point', point: 'RR_TR_In', height: 'frame', center: false });
  });

  it('Blender: its frame\'s origin is its own reference', () => {
    ref({ at: 'front', height: 'frame' }, 'blender');
    expect(blenderFrame(st(), '-Y').origin).toEqual([0, 0, 0]);
    // (Fusion's isn't changed by Blender's.)
    near(placedModel(st(), 'fusion').frame.origin, [0, groundOf(st()), -st().vehicle.wheelbase.value / 2]);
  });

  it('the scripts\' note says where the origin is', () => {
    ref({ at: 'front' });
    expect(placementText(placementOf(st(), 'fusion'), placedModel(st(), 'fusion'))).toContain('the origin at the front axle, on the ground');
  });
});
