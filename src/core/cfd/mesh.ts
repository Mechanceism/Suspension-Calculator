/**
 * Round 32, C1/C2: triangle surfaces for the CFD case — the car's parts as closed surfaces (one STL solid each), in the
 * car's frame (mm: x to the car's left, y up, z forward; the front axle at z = 0) until the case writer moves them
 * into the tunnel.
 */

export type P3 = [number, number, number];
export type Tri = [P3, P3, P3];

export interface Surface {
  /** The part's name: an OpenFOAM patch name (letters, digits and _ only; see `patchName`). */
  name: string;
  tris: Tri[];
}

/** A name OpenFOAM takes as a patch (and a file name): letters, digits and _, starting with a letter. */
export function patchName(name: string): string {
  const s = name.trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[A-Za-z]/.test(s) ? s : `part_${s || 'x'}`;
}

export const sub3 = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross3 = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot3 = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A 3 × 3 rotation (rows) and a translation: p ↦ R·p + t. */
export interface Xform { R: [P3, P3, P3]; t: P3 }
export const IDENTITY: Xform = { R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] };
export const apply = (x: Xform, p: P3): P3 => [dot3(x.R[0], p) + x.t[0], dot3(x.R[1], p) + x.t[1], dot3(x.R[2], p) + x.t[2]];
export const applyDir = (x: Xform, d: P3): P3 => [dot3(x.R[0], d), dot3(x.R[1], d), dot3(x.R[2], d)];
/** b after a: p ↦ b(a(p)). */
export function compose(b: Xform, a: Xform): Xform {
  const col = (j: number): P3 => [a.R[0][j], a.R[1][j], a.R[2][j]];
  const R = [0, 1, 2].map((i) => [0, 1, 2].map((j) => dot3(b.R[i]!, col(j)))) as [P3, P3, P3];
  return { R, t: apply(b, a.t) };
}
/** The inverse of a rigid transform (R orthonormal). */
export function invert(x: Xform): Xform {
  const R: [P3, P3, P3] = [[x.R[0][0], x.R[1][0], x.R[2][0]], [x.R[0][1], x.R[1][1], x.R[2][1]], [x.R[0][2], x.R[1][2], x.R[2][2]]];
  const t = applyDir({ R, t: [0, 0, 0] }, x.t);
  return { R, t: [-t[0], -t[1], -t[2]] };
}
/** A rotation by `a` (rad, right-handed) about an axis 0 = x, 1 = y, 2 = z through `at`. */
export function rotation(axis: 0 | 1 | 2, a: number, at: P3 = [0, 0, 0]): Xform {
  const c = Math.cos(a), s = Math.sin(a);
  const R: [P3, P3, P3] = axis === 0 ? [[1, 0, 0], [0, c, -s], [0, s, c]] : axis === 1 ? [[c, 0, s], [0, 1, 0], [-s, 0, c]] : [[c, -s, 0], [s, c, 0], [0, 0, 1]];
  const r = apply({ R, t: [0, 0, 0] }, at);
  return { R, t: [at[0] - r[0], at[1] - r[1], at[2] - r[2]] };
}
export const translation = (t: P3): Xform => ({ R: IDENTITY.R, t });
export const moved = (s: Surface, x: Xform, scale = 1): Surface => ({
  name: s.name,
  tris: s.tris.map((t) => t.map((p) => { const q = apply(x, p); return [q[0] * scale, q[1] * scale, q[2] * scale] as P3; }) as Tri),
});

export function bounds(surfaces: Surface[]): { lo: P3; hi: P3 } {
  const lo: P3 = [Infinity, Infinity, Infinity], hi: P3 = [-Infinity, -Infinity, -Infinity];
  for (const s of surfaces) for (const t of s.tris) for (const p of t) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, p[k]!); hi[k] = Math.max(hi[k]!, p[k]!); }
  return { lo, hi };
}

/** The enclosed volume (positive when the triangles face outward, counter-clockwise seen from outside). */
export function volume(s: Surface): number {
  let v = 0;
  for (const [a, b, c] of s.tris) v += dot3(a, cross3(b, c));
  return v / 6;
}

/**
 * Whether a surface is closed: every edge shared by exactly two triangles, in opposite directions (so it has an inside
 * snappyHexMesh can remove), and no triangle with no area. Points are matched to a tolerance (mm).
 */
export function closedCheck(s: Surface, tol = 1e-6): { closed: boolean; open: number; nonManifold: number; flipped: number; degenerate: number } {
  const key = (p: P3) => p.map((v) => Math.round(v / tol)).join(',');
  const edges = new Map<string, number>();
  let degenerate = 0;
  for (const t of s.tris) {
    const n = cross3(sub3(t[1], t[0]), sub3(t[2], t[0]));
    if (Math.hypot(...n) < tol * tol) degenerate++;
    const k = t.map(key);
    for (let i = 0; i < 3; i++) { const e = `${k[i]}|${k[(i + 1) % 3]}`; edges.set(e, (edges.get(e) ?? 0) + 1); }
  }
  let open = 0, nonManifold = 0, flipped = 0;
  for (const [e, n] of edges) {
    const [a, b] = e.split('|');
    const back = edges.get(`${b}|${a}`) ?? 0;
    if (n > 1) flipped++;
    if (back === 0) open++;
    else if (n + back > 2) nonManifold++;
  }
  return { closed: !open && !nonManifold && !flipped && !degenerate, open, nonManifold, flipped, degenerate };
}

const num = (v: number) => (Math.abs(v) < 1e-12 ? '0' : Number(v.toPrecision(9)).toString());

/** ASCII STL, one solid. */
export function stlAscii(s: Surface): string {
  const out: string[] = [`solid ${s.name}`];
  for (const t of s.tris) {
    const n = cross3(sub3(t[1], t[0]), sub3(t[2], t[0]));
    const l = Math.hypot(...n) || 1;
    out.push(`  facet normal ${num(n[0] / l)} ${num(n[1] / l)} ${num(n[2] / l)}`, '    outer loop');
    for (const p of t) out.push(`      vertex ${num(p[0])} ${num(p[1])} ${num(p[2])}`);
    out.push('    endloop', '  endfacet');
  }
  out.push(`endsolid ${s.name}`);
  return out.join('\n') + '\n';
}

/** A grid of points (rows × columns) to triangles, as a strip closed around (columns wrap) when `wrap`. */
export function gridTris(rows: P3[][], wrap: boolean): Tri[] {
  const out: Tri[] = [];
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i]!, b = rows[i + 1]!;
    const n = a.length;
    for (let j = 0; j < (wrap ? n : n - 1); j++) {
      const j1 = (j + 1) % n;
      out.push([a[j]!, b[j]!, b[j1]!], [a[j]!, b[j1]!, a[j1]!]);
    }
  }
  return out;
}

/** A ring closed by a fan to its centre (the triangles' order chosen by `flip`). */
export function capTris(ring: P3[], flip: boolean): Tri[] {
  const c: P3 = [0, 1, 2].map((k) => ring.reduce((a, p) => a + p[k]!, 0) / ring.length) as P3;
  const out: Tri[] = [];
  for (let j = 0; j < ring.length; j++) {
    const p = ring[j]!, q = ring[(j + 1) % ring.length]!;
    out.push(flip ? [c, q, p] : [c, p, q]);
  }
  return out;
}

/** Reversed triangles (inside out). */
export const flipped = (tris: Tri[]): Tri[] => tris.map(([a, b, c]) => [a, c, b]);
