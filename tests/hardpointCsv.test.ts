// Round 25, Z4: the hardpoint CSV, out and in, in every frame and both units.
import { describe, it, expect, beforeEach } from 'vitest';
import { useApp, defaultDesign, mergedCorners, rootOf, type PointKey } from '../src/app/store';
import { hardpointCsv, parseHardpointCsv, applyHardpointCsv, writeHardpoints } from '../src/app/hardpointCsv';
import { defaultMeasureFrame, type MeasureFrame } from '../src/app/measureFrame';

const st = () => useApp.getState();
const pointsOf = (root: 'FL' | 'RL') => mergedCorners(st())[rootOf(root, st().links)].geom.points;

describe('the hardpoint CSV', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined }); st().setLink('rearFromFront', false); });

  it('a row per point of every corner, named for its corner, with the frame and units said', () => {
    const csv = hardpointCsv(st());
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('# Suspension Calculator hardpoints');
    expect(lines[2]).toBe('# Units: mm');
    expect(lines[3]).toBe('Name,Corner,X,Y,Z,Point');
    const names = lines.slice(4).map((l) => l.split(',')[0]);
    for (const c of ['FL', 'FR', 'RL', 'RR']) expect(names).toContain(`${c}_UCA_Fwd`);
    // The right side the same numbers as the left in the tool's frame (each corner's X outboard).
    const row = (n: string) => lines.find((l) => l.startsWith(`${n},`))!.split(',').slice(2, 5);
    expect(row('FR_LCA_Out')).toEqual(row('FL_LCA_Out'));
  });

  const frames: [string, MeasureFrame][] = [
    ['tool', defaultMeasureFrame()],
    ['car', { ...defaultMeasureFrame(), mode: 'car', front: { x: 'face', faceX: 712, frameH: 105, plumbZ: 3 }, rear: { x: 'centerline', faceX: 0, frameH: 120, plumbZ: 0 } }],
    ['cad', { ...defaultMeasureFrame(), mode: 'cad', cad: { axes: ['B', 'R', 'U'], origin: [0, -105, 250] } }],
  ];
  for (const [label, mf] of frames) {
    for (const units of ['mm', 'in'] as const) {
      it(`out and back in (${label}, ${units}): the same points`, () => {
        st().setMeasureFrame(mf);
        const before = { FL: pointsOf('FL'), RL: pointsOf('RL') };
        const csv = hardpointCsv(st(), units);
        // Moved meanwhile: the file puts them back.
        st().setPoint('lcaOut', 1, '10');
        const a = applyHardpointCsv(st(), parseHardpointCsv(csv), 'mm');
        expect(a.warnings).toEqual([]);
        writeHardpoints(a);
        for (const r of ['FL', 'RL'] as const) {
          for (const k of Object.keys(before[r]) as PointKey[]) {
            if (!csv.includes(`${r}_`)) continue;
            before[r][k].forEach((f, i) => expect(pointsOf(r)[k][i]!.value, `${r} ${k} ${i}`).toBeCloseTo(f.value, units === 'mm' ? 2 : 1));
          }
        }
      });
    }
  }

  it('what it can’t use: unknown names, points the type doesn’t have, a linked corner that disagrees', () => {
    const text = [
      'Name;X;Y;Z',
      'FL_UCA_Fwd;251;280;150',
      'FR_UCA_Fwd;260;280;150',
      'FL_Pitman_End;1;2;3',
      'Front_Thing;1;2;3',
    ].join('\n');
    const p = parseHardpointCsv(text);
    expect(p.rows.length).toBe(3);
    const a = applyHardpointCsv(st(), p, 'mm');
    expect(a.set).toBe(1);
    expect(a.warnings.some((w) => /Front_Thing/.test(w))).toBe(true);
    expect(a.warnings.some((w) => /FL_Pitman_End.*not used/.test(w))).toBe(true);
    expect(a.warnings.some((w) => /FR differs from FL/.test(w))).toBe(true);
    writeHardpoints(a);
    expect(pointsOf('FL').ucaFwd[0]!.value).toBe(251);
  });

  it('only a linked corner’s rows: they set the design; no header; inches from the file', () => {
    const a = applyHardpointCsv(st(), parseHardpointCsv('# units: in\nFR_LCA_Out,22,2,0\n'), 'mm');
    expect(a.warnings).toEqual([]);
    writeHardpoints(a);
    expect(pointsOf('FL').lcaOut[0]!.value).toBeCloseTo(22 * 25.4, 6);
    expect(pointsOf('FL').lcaOut[1]!.value).toBeCloseTo(2 * 25.4, 6);
  });
});
