// Round 25, Z5: the whole-car model for the CAD exports, the zip, and the Fusion script.
import { describe, it, expect, beforeEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { useApp, defaultDesign, activePointKeys, layoutOf } from '../src/app/store';
import { cadModel, fusionParams } from '../src/app/cadExport';
import { fusionData, fusionPython, fusionManifest, fusionZip, DEFAULT_FUSION, FUSION_SCRIPT } from '../src/app/fusionExport';
import { crc32, zipFiles } from '../src/app/zip';
import { SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';
import { defaultMeasureFrame } from '../src/app/measureFrame';

const st = () => useApp.getState();

/** The files in a stored zip, read back from its central directory. */
function unzip(b: Uint8Array): { path: string; text: string }[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const end = b.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const n = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const out: { path: string; text: string }[] = [];
  for (let i = 0; i < n; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const size = v.getUint32(at + 20, true), nameLen = v.getUint16(at + 28, true), off = v.getUint32(at + 42, true);
    const path = dec.decode(b.subarray(at + 46, at + 46 + nameLen));
    const lnl = v.getUint16(off + 26, true);
    const data = b.subarray(off + 30 + lnl, off + 30 + lnl + size);
    expect(crc32(data)).toBe(v.getUint32(at + 16, true));
    out.push({ path, text: dec.decode(data) });
    at += 46 + nameLen;
  }
  return out;
}

describe('the CAD exports: the car in the CAD frame', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined }); });

  it('every corner’s points, placed on the car (the right side mirrored, the rear a wheelbase back)', () => {
    const m = cadModel(st());
    const g = st().geom;
    expect(m.points.length).toBe(4 * activePointKeys(g.kind ?? 'doubleWishbone', layoutOf(g), g.steerMechanism, g.steeredAxle).length);
    const p = (n: string) => m.points.find((x) => x.name === n)!.p;
    const wb = st().vehicle.wheelbase.value;
    expect(p('FL_Hub_Ctr')[0]).toBeCloseTo(g.points.wheelCenter[0].value, 6);
    expect(p('FR_Hub_Ctr')[0]).toBeCloseTo(-g.points.wheelCenter[0].value, 6);
    expect(p('RL_Hub_Ctr')[2]).toBeCloseTo(-wb + st().geom.points.wheelCenter[2].value, 0);
    // The ISO frame (X forward, Y left, Z up) from the ground under the front axle.
    // (The exports use My CAD's frame whatever the points page shows: here the tool's.)
    st().setMeasureFrame({ ...defaultMeasureFrame(), cad: { axes: ['F', 'L', 'U'], origin: [0, -100, 0] } });
    const iso = cadModel(st());
    expect(iso.points.find((x) => x.name === 'FR_Hub_Ctr')!.p).toEqual([g.points.wheelCenter[2].value, -g.points.wheelCenter[0].value, g.points.wheelCenter[1].value + 100]);
  });

  it('every link and part refers to points that are there, for every suspension type', () => {
    for (const kind of SUSPENSION_KINDS) {
      useApp.setState({ ...defaultDesign(), measureFrame: undefined });
      st().setSuspensionKindFor('FL', kind);
      const m = cadModel(st());
      const names = new Set(m.points.map((p) => p.name));
      for (const l of m.lines) { expect(names.has(l.a), `${kind} ${l.a}`).toBe(true); expect(names.has(l.b), `${kind} ${l.b}`).toBe(true); }
      for (const pt of m.parts) for (const n of pt.points) expect(names.has(n), `${kind} ${pt.name} ${n}`).toBe(true);
      if (kind !== 'custom') expect(m.lines.length, kind).toBeGreaterThan(3);
    }
  });
});

describe('the Fusion script', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined }); });

  it('user parameters: every point’s X, Y and Z, the sizes, the car, the springs; names Fusion accepts, each once', () => {
    const m = cadModel(st());
    const ps = fusionParams(st(), m, { sizes: true, car: true, springs: true });
    const names = ps.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
    const x = ps.find((p) => p.name === 'FL_UCA_Out_X')!;
    expect(x.unit).toBe('mm');
    expect(parseFloat(x.expr)).toBeCloseTo(m.points.find((p) => p.name === 'FL_UCA_Out')!.p[0], 3);
    for (const n of ['FL_Tire_Dia', 'RR_Whl_Camber', 'Wheelbase', 'Front_Track', 'FL_Sprg_Rate']) expect(names).toContain(n);
    expect(ps.find((p) => p.name === 'RR_Whl_Camber')!.unit).toBe('deg');
    expect(fusionParams(st(), m, { sizes: false, car: false, springs: false }).length).toBe(m.points.length * 3);
  });

  it('the script carries its data as JSON; the zip holds the script folder', () => {
    const data = fusionData(st(), DEFAULT_FUSION, 'Test car');
    const py = fusionPython(data);
    const json = /DATA = json\.loads\(r'''([\s\S]*?)'''\)/.exec(py)![1]!;
    expect(JSON.parse(json).parameters.length).toBe(data.parameters.length);
    expect(py).toContain('def run(context):');
    expect(JSON.parse(fusionManifest()).type).toBe('script');
    const files = unzip(fusionZip(st(), DEFAULT_FUSION, 'Test car'));
    expect(files.map((f) => f.path)).toEqual([`${FUSION_SCRIPT}/${FUSION_SCRIPT}.py`, `${FUSION_SCRIPT}/${FUSION_SCRIPT}.manifest`, `${FUSION_SCRIPT}/README.txt`]);
    expect(files[0]!.text).toBe(py.replace('Exported from: Test car', 'Exported from: Test car'));
    // (Written out for a Python compile check when asked.)
    if (process.env.SC_PY_OUT) writeFileSync(process.env.SC_PY_OUT, py);
  });

  it('a stored zip reads back (the CRC is the standard one)', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const files = unzip(zipFiles([{ path: 'a/b.txt', text: 'héllo' }, { path: 'c.txt', text: '' }]));
    expect(files).toEqual([{ path: 'a/b.txt', text: 'héllo' }, { path: 'c.txt', text: '' }]);
  });
});
