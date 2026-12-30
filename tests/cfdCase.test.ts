import { describe, it, expect } from 'vitest';
import { genericBody, WHEEL_SINK, type GenericBodyInput } from '../src/core/cfd/genericBody';
import { closedCheck, volume, cross3, type P3 } from '../src/core/cfd/mesh';
import { tunnelFrame, bodyPose, sixFromForces, carToTunnel0, type CfdDesign } from '../src/core/cfd/tunnel';
import { apply } from '../src/core/cfd/mesh';
import { openfoamCase, floorHeight, MESH_LEVELS } from '../src/core/cfd/openfoamCase';

// Round 32, C1 / C2: the body from the app's sizes, the tunnel's frame and the OpenFOAM case.
const car: GenericBodyInput = {
  wheelbase: 2600, groundY: -300, floor: { front: 140, rear: 150 },
  wheels: (['FL', 'FR', 'RL', 'RR'] as const).map((id) => ({ id, center: [id.endsWith('L') ? 760 : -760, -10, id.startsWith('F') ? 0 : -2600] as P3, radius: 315, width: 205 })),
};
const design: CfdDesign = { wheelbase: 2600, rhF: 300, rhR: 300, groundY: -300, floorF: 140 };
const straight = { rhF: 300, rhR: 300, yaw: 0, roll: 0, speed: 30 };
const near = (a: P3, b: P3, tol = 1e-9) => a.forEach((v, k) => expect(v).toBeCloseTo(b[k]!, -Math.log10(tol)));

/** OpenFOAM's dictionary syntax, enough to catch what would stop it reading: brackets balanced, every entry ended. */
function foamSyntax(text: string): string[] {
  const errs: string[] = [];
  const src = text.replace(/\/\/.*$/gm, '').replace(/"[^"]*"/g, '""');
  const stack: string[] = [];
  for (const ch of src) {
    if (ch === '{' || ch === '(') stack.push(ch);
    else if (ch === '}' || ch === ')') { const o = stack.pop(); if (!o || (o === '{') !== (ch === '}')) errs.push(`unbalanced ${ch}`); }
  }
  if (stack.length) errs.push(`unclosed ${stack.join('')}`);
  // A keyword with a value on one line ends with ';' (lines that open or close a block, list items and directives aside).
  for (const line of src.split('\n')) {
    const l = line.trim();
    if (!l || /^[#{}()]/.test(l) || /[{}();]$/.test(l) || /^[A-Za-z_"][\w.*|()"]*$/.test(l) || /^\(/.test(l)) continue;
    errs.push(`no ';': ${l}`);
  }
  return errs;
}

describe('the CFD case (round 32, C1 / C2)', () => {
  const shape = genericBody(car);

  it('the body from the sizes: every part closed and facing out; the wheels on the road, slightly into it', () => {
    expect(shape.parts.map((p) => p.name)).toEqual(['body', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']);
    for (const p of shape.parts) {
      expect(closedCheck(p, 1e-6)).toMatchObject({ closed: true });
      expect(volume(p)).toBeGreaterThan(0);
    }
    // The body: its floor at the ride height between the axles, about the car's size.
    const ys = shape.parts[0]!.tris.flat().map((p) => p[1]);
    expect(Math.min(...ys)).toBeGreaterThan(car.groundY + 130);
    expect(Math.min(...ys)).toBeLessThan(car.groundY + 160);
    for (const w of shape.wheels) {
      expect(w.center[1] - w.radius).toBeCloseTo(car.groundY, 9);
      expect(w.radius).toBeCloseTo(315 * (1 - WHEEL_SINK), 9);
      const lowest = Math.min(...shape.parts.find((p) => p.name === w.name)!.tris.flat().map((p) => p[1]));
      expect(lowest).toBeLessThan(car.groundY);
    }
  });

  it('the tunnel: forward is upstream, the car’s left is −Y, up is Z; the road at Z = 0', () => {
    const f = carToTunnel0(-300);
    near(apply(f, [0, -300, 1000]), [-1, 0, 0]);
    near(apply(f, [1000, -300, 0]), [0, -1, 0]);
    near(apply(f, [0, 700, 0]), [0, 0, 1]);
    // A rotation: the frame keeps its handedness.
    near(cross3([0, -1, 0], [0, 0, 1]), [-1, 0, 0]);
  });

  it('yaw: the air meets the car from its left front; its forces come back in the car’s heading axes', () => {
    const fr = tunnelFrame(design, { ...straight, yaw: 10 });
    const air = fr.toCar([30, 0, 0]);
    expect(air[2]).toBeLessThan(0); // rearward past the car
    expect(air[0]).toBeLessThan(0); // and toward its right
    expect(Math.atan2(-air[0], -air[2]) * 180 / Math.PI).toBeCloseTo(10, 9);
    // The car's forward points upstream and to the right (its heading to the right of its motion).
    const fwd = fr.dir([0, 0, 1]);
    expect(fwd[0]).toBeLessThan(0);
    expect(fwd[1]).toBeGreaterThan(0);
    // Drag along the air, lift up: CdA and ClA as the areas.
    const q = 0.5 * 1.225 * 30 * 30;
    const s0 = sixFromForces(tunnelFrame(design, straight), [q * 0.7, 0, -q * 0.4], [0, 0, 0], 1.225, 30);
    expect(s0.CdA).toBeCloseTo(0.7, 9);
    expect(s0.ClA).toBeCloseTo(-0.4, 9);
    expect(s0.CsA).toBeCloseTo(0, 9);
  });

  it('the pose: the body rises with the ride heights at each axle and rolls its left side up; the wheels stay', () => {
    const P = bodyPose(design, { ...straight, rhF: 320, rhR: 290, roll: 2 });
    const front = apply(P, [0, -160, 0]), rear = apply(P, [0, -160, -2600]);
    expect(front[1] + 160).toBeCloseTo(20, 6);
    expect(rear[1] + 160).toBeCloseTo(-10, 1);
    const left = apply(bodyPose(design, { ...straight, roll: 2 }), [700, -160, 0]);
    expect(left[1]).toBeGreaterThan(-160);
    const fr = tunnelFrame(design, { ...straight, rhF: 400, roll: 3 });
    near(fr.wheel([760, -10, 0]), tunnelFrame(design, straight).wheel([760, -10, 0]));
  });

  it('writes a case OpenFOAM can read: the tunnel, each part, the spinning wheels, the forces about the reference point', () => {
    const c = openfoamCase({ name: 'yaw5', shape, design, condition: { ...straight, yaw: 5, roll: 1 }, ref: [0, 0, -1300], mesh: 'coarse', cores: 2 });
    const f = c.files;
    for (const path of ['system/blockMeshDict', 'system/snappyHexMeshDict', 'system/surfaceFeatureExtractDict', 'system/controlDict', 'system/fvSchemes', 'system/fvSolution', 'system/decomposeParDict', 'constant/transportProperties', 'constant/turbulenceProperties', '0.orig/U', '0.orig/p', '0.orig/k', '0.orig/omega', '0.orig/nut']) {
      expect(f[path], path).toBeDefined();
      expect(foamSyntax(f[path]!), path).toEqual([]);
    }
    // Every patch has its condition in every field.
    const patches = ['inlet', 'outlet', 'ground', 'top', 'sides', 'body', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];
    for (const fld of ['U', 'p', 'k', 'omega', 'nut']) for (const p of patches) expect(f[`0.orig/${fld}`]).toMatch(new RegExp(`\\n    ${p}\\n    \\{`));
    // Each part an STL, closed, and a forces function object, plus the total.
    for (const p of c.info.parts) {
      expect(f[`constant/triSurface/${p.patch}.stl`]).toMatch(new RegExp(`^solid ${p.patch}\\n`));
      expect(f['system/controlDict']).toContain(`    ${p.forces}\n`);
    }
    expect(f['system/controlDict']).toContain('forces_total');
    expect(c.info.parts.filter((p) => p.role === 'wheel').map((p) => p.patch)).toEqual(['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']);
    expect(c.info.parts.find((p) => p.role === 'car')!.patch).toBe('body');
    // The wheels spin with the road: the tread at the bottom moves downstream at the speed.
    const m = f['0.orig/U']!.match(/wheel_FL\n    \{\n([\s\S]*?)\n    \}/)![1]!;
    const num = (s: string) => s.split(/\s+/).map(Number) as P3;
    const origin = num(m.match(/origin \(([^)]*)\)/)![1]!), axis = num(m.match(/axis \(([^)]*)\)/)![1]!), omega = Number(m.match(/omega ([^;]*);/)![1]);
    const R = origin[2]; // the centre's height above the road
    const tread = cross3(axis.map((a) => a * omega) as P3, [0, 0, -R]);
    // At 5° of yaw the wheel's rolling direction is turned with the car; along it, the tread moves at the speed.
    expect(Math.hypot(...tread)).toBeCloseTo(30, 6);
    expect(tread[0]).toBeGreaterThan(29.8);
    // The reference point: 1.3 m behind the front axle, on the road, turned by the yaw about the wheelbase's middle.
    const cofr = num(f['system/controlDict']!.match(/CofR\s+\(([^)]*)\)/)![1]!);
    expect(cofr[2]).toBeCloseTo(0, 6);
    expect(Math.hypot(cofr[0] - 1.3, cofr[1])).toBeLessThan(1e-6);
    // Two cores: decomposed; the fields restored before.
    expect(f['Allrun']).toMatch(/restore0Dir\nrunApplication decomposePar -copyZero\nrunParallel snappyHexMesh -overwrite/);
    expect(f['system/decomposeParDict']).toContain('numberOfSubdomains 2;');
    const info = JSON.parse(f['caseInfo.json']!);
    expect(info).toMatchObject({ format: 'suspension-cfd-case', version: 1, condition: { yaw: 5, roll: 1 }, iterations: MESH_LEVELS.coarse.iterations });
  });

  it('the tunnel is around the car with room, the air start inside it and outside the car; finer meshes have more cells', () => {
    const c = openfoamCase({ name: 'd', shape, design, condition: straight, ref: [0, 0, -1300], mesh: 'coarse' });
    const v = [...c.files['system/blockMeshDict']!.matchAll(/^\s+\(([-\d.e ]+)\)$/gm)].map((m) => m[1]!.split(' ').map(Number));
    expect(v).toHaveLength(8);
    const loc = c.files['system/snappyHexMeshDict']!.match(/locationInMesh \(([^)]*)\)/)![1]!.split(' ').map(Number);
    // Ahead of the car (the nose is near X = −0.65 m), inside the tunnel.
    expect(loc[0]).toBeLessThan(-1);
    expect(loc[0]).toBeGreaterThan(v[0]![0]!);
    expect(loc[2]).toBeGreaterThan(0);
    // Serial: no decomposition; the fields restored after the mesh.
    expect(c.files['Allrun']).toMatch(/runApplication snappyHexMesh -overwrite\nrestore0Dir\n/);
    const cells = (['coarse', 'medium', 'fine'] as const).map((m) => openfoamCase({ name: m, shape, design, condition: straight, ref: [0, 0, 0], mesh: m }).info.cellsEstimate);
    expect(cells[0]).toBeLessThan(cells[1]!);
    expect(cells[1]).toBeLessThan(cells[2]!);
    expect(cells[0]).toBeLessThan(1.5e6);
    expect(() => openfoamCase({ name: 'x', shape, design, condition: { ...straight, speed: 0 }, ref: [0, 0, 0], mesh: 'coarse' })).toThrow(/speed/);
  });

  // Round 38, V6: Medium's cells were too few under the floor (half its suction), and Fine's too (its lift 30 % up).
  const snappy = (c: typeof straight, mesh: 'coarse' | 'medium' | 'fine' = 'medium', s = shape, d = design) => openfoamCase({ name: 'f', shape: s, design: d, condition: c, ref: [0, 0, 0], mesh });
  const boxOf = (t: string) => { const m = t.match(/refineFloor \{ type searchableBox; min \(([^)]*)\); max \(([^)]*)\);/); return m && { min: m[1]!.split(' ').map(Number), max: m[2]!.split(' ').map(Number) }; };
  const levelOf = (t: string) => Number(t.match(/refineFloor \{ mode inside; levels \(\(1e15 (\d+)\)\)/)?.[1] ?? 0);

  it.each(['medium', 'fine'] as const)('%s fills the gap under the floor with cells: from the road to just above the floor, under the whole body', (mesh) => {
    const t = snappy(straight, mesh).files['system/snappyHexMeshDict']!;
    expect(foamSyntax(t)).toEqual([]);
    const b = boxOf(t)!;
    expect(b.min[2]).toBe(0);
    expect(b.max[2]).toBeGreaterThan(0.15);
    expect(b.max[2]).toBeLessThan(0.2);
    expect(b.min[0]).toBeLessThan(-0.6);
    expect(b.max[1]).toBeGreaterThan(0.8);
    expect(levelOf(t)).toBeGreaterThan(MESH_LEVELS[mesh].near);
    expect(levelOf(t)).toBeLessThanOrEqual(MESH_LEVELS[mesh].surface[1]);
    expect(boxOf(snappy(straight, 'coarse').files['system/snappyHexMeshDict']!)).toBeNull();
  });

  it('every case of a sweep has the same cells there; the box follows the ride height; a high floor needs none', () => {
    const at = (c: Partial<typeof straight>) => snappy({ ...straight, ...c }).files['system/snappyHexMeshDict']!;
    const low = at({ rhF: 270, rhR: 270 }), high = at({ rhF: 340, rhR: 340 });
    for (const t of [low, high, at({ yaw: 10 }), at({ roll: 3 })]) expect(levelOf(t)).toBe(levelOf(at({})));
    expect(boxOf(high)!.max[2]! - boxOf(low)!.max[2]!).toBeCloseTo(1.2 * 0.07, 3);
    const up = { ...shape, parts: shape.parts.map((p) => (p.name === 'body' ? { ...p, tris: p.tris.map((t) => t.map((q) => [q[0], q[1] + 900, q[2]]) as typeof t) } : p)) };
    expect(boxOf(snappy(straight, 'medium', up).files['system/snappyHexMeshDict']!)).toBeNull();
  });

  it('the floor’s height: the broad floor’s, not a low lip’s', () => {
    const slab = (x0: number, x1: number, z: number, name: string) => ({ name, tris: [[[x0, -0.5, z], [x1, 0.5, z], [x1, -0.5, z]], [[x0, -0.5, z], [x0, 0.5, z], [x1, 0.5, z]], [[x0, -0.5, z + 1], [x1, -0.5, z + 1], [x1, 0.5, z + 1]]] as [P3, P3, P3][] });
    expect(floorHeight([slab(0, 3, 0.15, 'floor'), slab(-0.2, 0, 0.05, 'lip')])).toBeCloseTo(0.15, 9);
    expect(floorHeight([])).toBe(0);
  });
});
