// Round 25, Z2: what the points are measured from (the tool's frame, on the car, my CAD).
import { describe, it, expect, beforeEach } from 'vitest';
import { useApp, defaultDesign, pickDesign, toGeometry, mountedTireWidth } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';
import {
  columns, toShown, fromShown, defaultMeasureFrame, rightHanded, axesValid, CAD_PRESETS, readMeasureFrame, isDefaultFrame,
  type MeasureFrame,
} from '../src/app/measureFrame';
import { frameFor } from '../src/app/panels/MeasureFrom';

const P: [number, number, number] = [600, 160, 12];
const back = (mf: MeasureFrame, corner: 'FL' | 'FR' | 'RL' | 'RR', wb: number, p: [number, number, number]) => {
  const cols = columns(mf, corner, wb);
  const shown = toShown(cols, p);
  const out: [number, number, number] = [0, 0, 0];
  cols.forEach((c, i) => { const r = fromShown(c, shown[i]!); out[r.axis] = r.value; });
  return { shown, out };
};

describe('measured from', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined }); });

  it('the tool’s frame shows the points as stored', () => {
    expect(toShown(columns(undefined, 'FL', 2500), P)).toEqual(P);
    expect(toShown(columns(defaultMeasureFrame(), 'RR', 2500), P)).toEqual(P);
  });

  it('on the car: in from the tire face, up from the ground, forward of the hub’s plumb mark; and back', () => {
    const mf: MeasureFrame = { ...defaultMeasureFrame(), mode: 'car', front: { x: 'face', faceX: 720, frameH: 110, plumbZ: 12 }, rear: { x: 'centerline', faceX: 0, frameH: 130, plumbZ: 0 } };
    const f = back(mf, 'FL', 2500, P);
    expect(f.shown).toEqual([120, 270, 0]);
    expect(f.out).toEqual(P);
    // The rear its own references; the right side the same as the left (each corner's X is outboard).
    expect(back(mf, 'RR', 2500, P).shown).toEqual([600, 290, 12]);
    expect(back(mf, 'FR', 2500, P).shown).toEqual([120, 270, 0]);
  });

  it('my CAD: whole-car coordinates in its axes, from its origin; and back', () => {
    const iso = CAD_PRESETS.find((p) => p.id === 'iso')!.axes;
    const mf: MeasureFrame = { ...defaultMeasureFrame(), mode: 'cad', cad: { axes: iso, origin: [0, -110, 0] } };
    // ISO 8855 (X forward, Y left, Z up), the origin on the ground under the front axle.
    expect(back(mf, 'FL', 2500, P).shown).toEqual([12, 600, 270]);
    expect(back(mf, 'FR', 2500, P).shown).toEqual([12, -600, 270]);
    expect(back(mf, 'RL', 2500, P).shown).toEqual([-2488, 600, 270]);
    for (const c of ['FL', 'FR', 'RL', 'RR'] as const) expect(back(mf, c, 2500, P).out).toEqual(P);
    // The car body grid (X back, Y right, Z up).
    const body: MeasureFrame = { ...mf, cad: { axes: CAD_PRESETS.find((p) => p.id === 'body')!.axes, origin: [0, 0, 0] } };
    expect(back(body, 'RR', 2500, P).shown).toEqual([2488, 600, 160]);
    for (const c of ['FL', 'FR', 'RL', 'RR'] as const) expect(back(body, c, 2500, P).out).toEqual(P);
  });

  it('the axes: every preset right-handed; a mirror image and two along one line caught', () => {
    for (const p of CAD_PRESETS) { expect(axesValid(p.axes), p.id).toBe(true); expect(rightHanded(p.axes), p.id).toBe(true); }
    expect(rightHanded(['L', 'U', 'B'])).toBe(false);
    expect(axesValid(['F', 'B', 'U'])).toBe(false);
  });

  it('On the car starts from the design’s tire face, frame height and hub', () => {
    const s = useApp.getState();
    const mf = frameFor(s, 'car');
    const g = toGeometry(s.geom);
    expect(mf.front.faceX).toBeCloseTo(Math.abs(g.wheel.center.x) + mountedTireWidth(s.geom.scalars) / 2, 0);
    expect(mf.front.frameH).toBeCloseTo(s.geom.scalars.tireDiameter.value / 2 - s.geom.points.wheelCenter[1].value, 0);
    // With a ride height: that height.
    useApp.setState({ rideHeight: { ...s.rideHeight, on: true, front: { text: '95', value: 95 } } });
    expect(frameFor({ ...useApp.getState(), measureFrame: undefined }, 'car').front.frameH).toBe(95);
  });

  it('saved with the project (the tool’s frame not written); an odd one read as the default', () => {
    expect(serializeProject(pickDesign(useApp.getState()), 'P').measureFrame).toBeUndefined();
    const mf: MeasureFrame = { ...defaultMeasureFrame(), mode: 'cad', cad: { axes: ['F', 'L', 'U'], origin: [0, -110, 0] } };
    useApp.getState().setMeasureFrame(mf);
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'P')));
    expect(file.measureFrame).toEqual(mf);
    expect(importProject(file).design.measureFrame).toEqual(mf);
    expect(readMeasureFrame({ mode: 'cad', cad: { axes: ['F', 'F', 'U'] } })!.cad.axes).toEqual(['L', 'U', 'F']);
    useApp.getState().setMeasureFrame(defaultMeasureFrame());
    expect(useApp.getState().measureFrame).toBeUndefined();
    expect(isDefaultFrame(undefined)).toBe(true);
  });
});
