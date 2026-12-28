import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { parseStl, parseObj, parseMeshFile } from '../src/core/cfd/importMesh';
import { volume, bounds, type P3, type Surface } from '../src/core/cfd/mesh';
import { toCarFrame, guessUnits, placeOwn, type OwnModel } from '../src/app/cfd/ownShape';
import { cfdCarOf, cfdCases, DEFAULT_CFD } from '../src/app/cfd/cfdSetup';
import { ownFromMesh, useCfd } from '../src/app/cfd/cfdLink';
import { requestLiveMesh } from '../src/app/live/liveLink';
import { defaultPlacement, postOf, applyPost, baseFrame, blenderForward, type Placement } from '../src/app/placement';
import { placementOf, refOf, cadFrameOf } from '../src/app/cadExport';
import { blenderFrame } from '../src/app/blenderExport';
import { dirAxis, type CadFrame } from '../src/app/measureFrame';

// Round 32, C3: your own model for the CFD — read from STL / OBJ, put in the car's frame as Fusion or Blender place
// the car, its wheels found.
const st = () => useApp.getState();
beforeEach(() => { st().applyDesign(defaultDesign(), null, null); useCfd.setState({ own: null, useOwn: false }); });

const box = (lo: P3, hi: P3): Surface['tris'] => {
  const c = (i: number): P3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  const q = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  return q.flatMap(([a, b, cc, d]) => [[c(a!), c(b!), c(cc!)], [c(a!), c(cc!), c(d!)]] as Surface['tris']);
};
const stlText = (parts: Surface[]) => parts.map((p) => [`solid ${p.name}`, ...p.tris.flatMap((t) => ['facet normal 0 0 0', ' outer loop', ...t.map((v) => `  vertex ${v.join(' ')}`), ' endloop', 'endfacet']), `endsolid ${p.name}`].join('\n')).join('\n');
const stlBinary = (tris: Surface['tris']) => {
  const b = new Uint8Array(84 + tris.length * 50), v = new DataView(b.buffer);
  v.setUint32(80, tris.length, true);
  tris.forEach((t, k) => t.forEach((p, j) => p.forEach((x, i) => v.setFloat32(84 + k * 50 + 12 + j * 12 + i * 4, x, true))));
  return b;
};

/** The car's frame to the CAD's, as the live links send points (the base frame, then the placement). */
const toCad = (f: CadFrame, post: ReturnType<typeof postOf>, p: P3): P3 => {
  const out: P3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) { const [ax, sign] = dirAxis(f.axes[i]!); out[i] = sign * (p[ax] - f.origin[ax]); }
  return applyPost(post, out) as P3;
};

describe('reading a model (round 32, C3)', () => {
  it('reads text STL solids as parts, binary STL, and OBJ objects and groups (quads split, negative indices)', () => {
    const a = box([0, 0, 0], [1, 1, 1]), b = box([2, 0, 0], [3, 1, 1]);
    const t = parseStl(new TextEncoder().encode(stlText([{ name: 'body', tris: a }, { name: 'wing', tris: b }])));
    expect(t.parts.map((p) => [p.name, p.tris.length])).toEqual([['body', 12], ['wing', 12]]);
    const bin = parseStl(stlBinary([...a, [[0, 0, 0], [1, 0, 0], [2, 0, 0]]]), 'scan');
    expect(bin.parts.map((p) => [p.name, p.tris.length])).toEqual([['scan', 12]]);
    expect(bin.notes.join()).toMatch(/1 triangles with no area/);
    const obj = parseObj(['v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0', 'f 1 2 3 4', 'o wing', 'f -4/1 -3/2 -2/3', 'g floor', 'f 1//1 2//1 9'].join('\n'), 'm');
    expect(obj.parts.map((p) => [p.name, p.tris.length])).toEqual([['m', 2], ['wing', 1]]);
    expect(obj.notes.join()).toMatch(/1 faces/);
    expect(parseMeshFile(new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3'), 'x.obj').parts).toHaveLength(1);
    expect(guessUnits([{ name: 'b', tris: box([0, 0, 0], [4.2, 1.4, 1.8]) }], 2600)).toBe('m');
    expect(guessUnits([{ name: 'b', tris: box([0, 0, 0], [420, 140, 180]) }], 2600)).toBe('cm');
  });
});

describe('placing it in the car (round 32, C3)', () => {
  const CASES: Partial<Placement>[] = [{}, { rotate: [0, 0, 90], move: [100, -20, 5] }, { rotate: [12, -30, 75], mirror: [true, false, false], move: [1, 2, 3] }];
  it('takes a point placed as in Fusion or in Blender back to the car\'s frame, any placement', () => {
    const p: P3 = [-412.5, 133.25, -1820.75];
    for (const c of CASES) {
      st().setPlacement('fusion', { ...defaultPlacement('fusion'), ...c });
      st().setPlacement('blender', { ...defaultPlacement('blender'), ...c });
      const fp = placementOf(st(), 'fusion');
      const inFusion = toCad(baseFrame(fp, refOf(st(), fp), cadFrameOf(st())), postOf(fp), p);
      toCarFrame(st(), { units: 'mm', frame: 'fusion' })(inFusion).forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 6));
      const bp = placementOf(st(), 'blender');
      const inBlender = toCad(blenderFrame(st(), blenderForward(bp)), postOf(bp), p).map((v) => v / 1000) as P3;
      toCarFrame(st(), { units: 'm', frame: 'blender' })(inBlender).forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 6));
    }
  });

  it('finds the model\'s wheels (several parts of one as one), puts the body first, keeps it right side out through a mirror', () => {
    st().setPlacement('blender', { ...defaultPlacement('blender'), mirror: [true, false, false], rotate: [0, 0, 30] });
    const generic = cfdCarOf(st())!;
    const bp = placementOf(st(), 'blender');
    const bf = blenderFrame(st(), blenderForward(bp)), post = postOf(bp);
    // (A model is right side out where it was made: through the mirror, its triangles' order turns.)
    const toB = (s: Surface): Surface => ({ name: s.name, tris: s.tris.map((t) => [t[0], t[2], t[1]].map((q) => toCad(bf, post, q).map((v) => v / 1000)) as Surface['tris'][number]) });
    // (The generic body and wheels as a model from Blender, the wheels renamed and the front left in two parts.)
    const body = generic.shape.parts.find((p) => p.name === 'body')!;
    const wheels = generic.shape.parts.filter((p) => /^wheel_/.test(p.name));
    const fl = wheels.find((w) => w.name === 'wheel_FL')!;
    const parts = [toB({ name: 'Tyre FR', tris: wheels.find((w) => w.name === 'wheel_FR')!.tris }), toB({ name: 'Car', tris: body.tris }),
      toB({ name: 'FL tire', tris: fl.tris.slice(0, 100) }), toB({ name: 'FL rim', tris: fl.tris.slice(100) }),
      ...wheels.filter((w) => /R[LR]$/.test(w.name)).map((w) => toB({ name: `Object ${w.name.slice(-2)}`, tris: w.tris }))];
    const m: OwnModel = { name: 'mine', from: 'blender', parts, units: 'm', frame: 'blender', wheels: 'model', notes: [] };
    const cw = generic.shape.wheels.map((w) => ({ id: w.name.slice(6), center: w.center, radius: w.radius, width: 200 }));
    const placed = placeOwn(st(), m, cw, wheels);
    expect(placed.shape.parts[0]!.name).toBe('Car');
    expect(placed.shape.parts.map((p) => p.name).sort()).toEqual(['Car', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']);
    expect(placed.shape.parts.find((p) => p.name === 'wheel_FL')!.tris).toHaveLength(fl.tris.length);
    expect(placed.shape.wheels).toHaveLength(4);
    expect(placed.ownWheels).toBe(true);
    for (const p of placed.shape.parts) expect(volume(p)).toBeGreaterThan(0);
    const b0 = bounds([body]), b1 = bounds([placed.shape.parts[0]!]);
    b0.lo.forEach((v, i) => expect(b1.lo[i]).toBeCloseTo(v, 3));
    expect(placed.notes).toEqual([]);
    // The app's wheels in their place.
    const app = placeOwn(st(), { ...m, wheels: 'app' }, cw, wheels);
    expect(app.ownWheels).toBe(false);
    expect(app.shape.parts.map((p) => p.name)).toEqual(['Car', ...wheels.map((w) => w.name)]);
  });

  it('runs the sweep with it: the cases carry its parts, an open part is said, no body is refused', () => {
    const generic = cfdCarOf(st())!;
    const body = generic.shape.parts.find((p) => p.name === 'body')!;
    const wing: Surface = { name: 'wing', tris: box([-600, 700, -3000], [600, 760, -2700]).slice(0, 10) };
    const own: OwnModel = { name: 'mine', from: 'file', parts: [{ name: 'shell', tris: body.tris }, wing], units: 'mm', frame: 'app', wheels: 'model', notes: [] };
    const car = cfdCarOf(st(), DEFAULT_CFD, own)!;
    expect(car.shapeFrom).toMatch(/mine \(2 parts, the app.s wheels/);
    expect(car.notes.join('\n')).toMatch(/No wheels found/);
    expect(car.notes.join('\n')).toMatch(/Not closed.*wing/);
    expect(car.design.floorF).toBeCloseTo(generic.design.floorF!, 1);
    const c = cfdCases(car)[0]!;
    expect(c.info.parts.map((p) => [p.name, p.role])).toEqual([['shell', 'car'], ['wing', 'part'], ...['FL', 'FR', 'RL', 'RR'].map((id) => [`wheel_${id}`, 'wheel'])]);
    expect(Object.keys(c.files)).toContain('constant/triSurface/wing.stl');
    expect(() => cfdCarOf(st(), DEFAULT_CFD, { ...own, parts: generic.shape.parts.filter((p) => /^wheel_/.test(p.name)) })).toThrow(/no body/);
  });

  it('takes the model Fusion or Blender sends (flat vertices and triangles)', () => {
    const m = ownFromMesh({ type: 'mesh', units: 'mm', parts: [{ name: 'Body1', v: [0, 0, 0, 1, 0, 0, 0, 1, 0], f: [0, 1, 2, 0, 1, 7] }, { name: 'empty', v: [], f: [] }], selected: true, file: 'Car v3' }, 'fusion', 'Fusion');
    expect(m).toMatchObject({ name: 'Car v3 (picked)', from: 'fusion', frame: 'fusion', units: 'mm' });
    expect(m.parts.map((p) => [p.name, p.tris.length])).toEqual([['Body1', 1]]);
    expect(m.notes.join()).toMatch(/1 triangles/);
    expect(requestLiveMesh()).toBe(false);
  });
});
