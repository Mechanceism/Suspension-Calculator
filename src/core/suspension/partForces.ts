/**
 * Round 11, M4b: the force in each part of a corner (docs/MATH.md § Tests: breaking).
 *
 * At a solved position every joint of the linkage is rigid and the coilover holds the wheel at its travel (a rod of its
 * length now, in place of the travel input). A force F at the contact point (on the upright) is then held by the joints
 * alone: for small motions x of the moving bodies (a translation and rotation each) the virtual work of F and of the
 * joints' forces is zero,
 *
 *   Jᵀ λ = −f        J = the joints' Jacobian (one row per scalar relation), f = Gᵀ F (F's generalized force)
 *
 * and each relation's multiplier λᵢ is the force it carries: a rod's (fixed distance) the force along it, a ball joint's
 * (two points coincide) the force through it, a hinge's the force at each of its two axis points. With exactly as many
 * relations as freedoms (a determinate linkage) λ is unique; with more it is the least-squares (smallest) one.
 */
import { type Vec3, vec3, add, sub, normalize, cross, dot, scale, length, perpendicular, Y_AXIS } from '../math/vec3';
import type { PartLoad } from './strength';
import { mul, fromRotationVector } from '../math/mat3';
import { solveLinear } from '../math/linalg';
import type { ConstraintSystem, Poses } from '../solver/system';

/** One relation's multipliers (N): its name and its λ, in its rows' order. */
export interface JointForce { name: string; lambda: number[] }

/**
 * The joints' forces (λ per relation, N) under each force (N) at `point` on body `on`, or null when the linkage can't
 * hold it (a freedom nothing holds, or no solution).
 */
export function jointForces(sys: ConstraintSystem, poses: Poses, on: string, point: Vec3, forces: Vec3[]): JointForce[][] | null {
  const moving = sys.freeBodies.map((b) => b.id).filter((b) => poses[b]);
  if (!moving.includes(on)) return null;
  const n = 6 * moving.length;
  const idx = (b: string) => moving.indexOf(b) * 6;
  // Rotations scaled by the body's size, so the columns are of one size (mm).
  const size = (b: string) => Math.max(sys.getBody(b).size, 1);
  const perturb = (b: string, k: number, h: number): Poses => {
    const p = poses[b]!;
    const d = [0, 0, 0, 0, 0, 0]; d[k] = h;
    const s = 1 / size(b);
    const R = k >= 3 ? mul(fromRotationVector(vec3(d[3]! * s, d[4]! * s, d[5]! * s)), p.rotation) : p.rotation;
    return { ...poses, [b]: { position: add(p.position, vec3(d[0]!, d[1]!, d[2]!)), rotation: R } };
  };
  const m = sys.residuals(poses).length;
  if (m < n) return null;
  const J: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(0));
  for (const b of moving) for (let k = 0; k < 6; k++) {
    const h = 1e-5;
    const rp = sys.residuals(perturb(b, k, h)), rm = sys.residuals(perturb(b, k, -h));
    for (let i = 0; i < m; i++) J[i]![idx(b) + k] = (rp[i]! - rm[i]!) / (2 * h);
  }
  // JᵀJ, lightly regularized; λ = J y with JᵀJ y = −f is the smallest λ that holds f.
  const A: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let a = 0; a < n; a++) for (let c = a; c < n; c++) {
    let s = 0;
    for (let i = 0; i < m; i++) s += J[i]![a]! * J[i]![c]!;
    A[a]![c] = s; A[c]![a] = s;
  }
  const scaleA = Math.max(1e-12, ...A.map((r, i) => r[i]!));
  for (let i = 0; i < n; i++) A[i]![i]! += 1e-12 * scaleA;
  const r = sub(point, poses[on]!.position);
  const o = idx(on), s = size(on);
  const names = sys.constraintList.map((c) => ({ name: c.name, size: c.size }));
  const out: JointForce[][] = [];
  for (const F of forces) {
    // f = Gᵀ F: the point moves by dv + (dω/size) × r.
    const t = cross(r, F);
    const f = new Array<number>(n).fill(0);
    f[o] = -F.x; f[o + 1] = -F.y; f[o + 2] = -F.z;
    f[o + 3] = -t.x / s; f[o + 4] = -t.y / s; f[o + 5] = -t.z / s;
    const y = solveLinear(A, f);
    if (!y) return null;
    const lam = J.map((row) => row.reduce((acc, v, j) => acc + v * y[j]!, 0));
    // The linkage holds F only if Jᵀλ = −f (otherwise some freedom has nothing to hold it).
    let err = 0, ref = 0;
    for (let j = 0; j < n; j++) {
      let v = 0;
      for (let i = 0; i < m; i++) v += J[i]![j]! * lam[i]!;
      err = Math.max(err, Math.abs(v - f[j]!)); ref = Math.max(ref, Math.abs(f[j]!));
    }
    if (!(err <= 1e-4 * Math.max(ref, 1))) return null;
    let at = 0;
    out.push(names.map((c) => { const l = lam.slice(at, at + c.size); at += c.size; return { name: c.name, lambda: l }; }));
  }
  return out;
}

/** One part's force, N. */
export interface PartForce { part: string; force: number }

const mag = (l: number[], from = 0, to = l.length) => Math.hypot(...l.slice(from, to));

/**
 * The parts a relation stands for and their forces: an arm's frame hinge is its two legs (the force at each pivot), a
 * ball joint or rod its own (`axis`: the hinge's, p1 → p2, to share its thrust; `ends`: a single arm's pivots' names); `strut`: a MacPherson corner (its coilover is the strut); `kind`: a custom linkage's joint
 * kind. Travel inputs aren't parts.
 */
export function partsOf(j: JointForce, o: { strut?: boolean; kind?: string; axis?: Vec3; ends?: [string, string] } = {}): PartForce[] {
  const l = j.lambda;
  // A frame hinge's two pivots: the first point's row takes the force along the axis too; the bushings share it.
  const legs = (arm: string, a: string, b: string): PartForce[] => {
    const u = o.axis ? normalize(o.axis) : null;
    const ax = u ? l[0]! * u.x + l[1]! * u.y + l[2]! * u.z : 0;
    const p1 = Math.sqrt(Math.max(0, mag(l, 0, 3) ** 2 - ax * ax) + (ax / 2) ** 2), p2 = Math.hypot(mag(l, 3, 5), ax / 2);
    return [{ part: `${arm}, ${a}`, force: p1 }, { part: `${arm}, ${b}`, force: p2 }];
  };
  if (!o.kind) switch (j.name) {
    case 'UCA pivot': return legs('upper arm', 'front leg', 'rear leg');
    case 'LCA pivot': return legs('lower arm', 'front leg', 'rear leg');
    case 'arm pivot': return legs('arm', ...(o.ends ?? ['front pivot', 'rear pivot']));
    case 'UCA ball joint': return [{ part: 'upper ball joint', force: mag(l) }];
    case 'LCA ball joint': return [{ part: 'lower ball joint', force: mag(l) }];
    case 'strut through the top mount': return [{ part: 'strut (side load)', force: mag(l) }];
    case 'spring / damper': return [{ part: o.strut ? 'strut' : 'coilover and its mounts', force: mag(l) }];
  }
  if (j.name.startsWith('travel') && !o.kind) return [];
  // A hinge (its first point, then across the axis at its second: 3 + 2 rows), a cylinder or slider (each of two
  // points across the axis: 2 + 2; a slider's last row is a twist): the larger of its two points' forces.
  const k = o.kind ?? (l.length === 5 ? 'hinge' : '');
  if (k === 'hinge' && l.length === 5) return [{ part: j.name, force: Math.max(mag(l, 0, 3), mag(l, 3, 5)) }];
  if ((k === 'cylinder' || k === 'slider') && l.length >= 4) return [{ part: j.name, force: Math.max(mag(l, 0, 2), mag(l, 2, 4)) }];
  return [{ part: j.name, force: mag(l) }];
}

// ---------------------------------------------------------------------------------------------
// Round 23, step 1: each part's load with its sign and its direction kept (strength.ts PartLoad). jointForces solves
// Jᵀλ = −Gᵀ F (its f holds −F), so the relations act on the bodies as +Jᵀλ, holding the applied F: for a rod
// (|a − b| − L) that is +λ along b → a on a, so λ > 0 pushes its ends apart — the rod is pushed (compression); for a
// ball joint (a − b), +λ on a and −λ on b; for a frame hinge (chassis → body: b₁ − a₁ at its first point, then
// (b₂ − a₂)·e₁, ·e₂ across the axis at its second), +λ on the body at each point. (Checked: bump pushes the coilover,
// a cornering force pushing the tire in pushes the lower arm and pulls the upper — tests/strength.test.ts.)

/** A rod's force along it (N; + pulled). */
export const linkForce = (j: JointForce): number => -(j.lambda[0] ?? 0);

/**
 * A hinge between the chassis (or a body, `p1` → `p2` where it is now) and the body it carries: the force on the
 * carried body at each point (N), the thrust along the axis shared by the two (as partsOf does: the bushings share it).
 */
export function hingeForces(j: JointForce, p1: Vec3, p2: Vec3): { at1: Vec3; at2: Vec3; axis: Vec3 } {
  const l = j.lambda;
  const u = normalize(sub(p2, p1));
  const e1 = perpendicular(u), e2 = cross(u, e1);
  const v1 = vec3(l[0] ?? 0, l[1] ?? 0, l[2] ?? 0);
  const v2 = add(scale(e1, l[3] ?? 0), scale(e2, l[4] ?? 0));
  const ax = dot(v1, u);
  return { at1: add(sub(v1, scale(u, ax)), scale(u, ax / 2)), at2: add(v2, scale(u, ax / 2)), axis: u };
}

/** A joint's load from the force through it: across its axis (radial) and along it (axial); no axis: all radial. */
export function jointLoad(part: string, F: Vec3, axis?: Vec3): PartLoad {
  if (!axis) return { part, kind: 'joint', radial: length(F), axial: 0 };
  const k = normalize(axis), a = dot(F, k);
  return { part, kind: 'joint', radial: length(sub(F, scale(k, a))), axial: a };
}

/** Something mounted on an arm leg (round 23): what it is, its force on the arm (N) and where it acts (mm). */
export interface LegMount { what: string; at: Vec3; F: Vec3 }

/**
 * An arm leg's load from the force on the arm at its pivot end (`pivot` → `apex`, the ball joint): along it (+ pulled:
 * a force at the pivot pointing away from the apex) and across it.
 *
 * Round 23 (the user: "Please support bending between the ends"): with `mounts` (a coilover or pushrod on this leg,
 * see DoubleWishbone's loadMapper), the leg is the same beam held at the ball joint, now loaded at its pivot and at each
 * mount where it really is (off the leg's line too: through its tab). Each section's moment is that of the forces on
 * its pivot side, M(x) = Σ (rᵢ − c(x)) × Fᵢ; split into bending (across the leg) and twist (about it). The worst
 * section is the one with the most equivalent moment √(M² + ¾ T²) (a round tube's von Mises, σ = M c / I and
 * τ = T c / 2I), looked for just before and after each mount and at the ball joint (M is piecewise linear in x). Past
 * the mounts the force along the leg is theirs and the pivot's together (`axialOut`). With no mount: bending = across ×
 * length, no twist, as before.
 */
export function legLoad(part: string, F: Vec3, pivot: Vec3, apex: Vec3, mounts: readonly LegMount[] = []): PartLoad {
  const d = sub(apex, pivot), L = length(d);
  const u = L > 1e-9 ? scale(d, 1 / L) : vec3(1, 0, 0);
  const a = dot(F, u);
  const base = { part, kind: 'leg' as const, axial: -a, transverse: length(sub(F, scale(u, a))), length: L };
  if (!mounts.length) return base;
  const along = (r: Vec3) => Math.min(L, Math.max(0, dot(sub(r, pivot), u)));
  const ms = mounts.map((m) => ({ ...m, s: along(m.at) })).sort((x, y) => x.s - y.s);
  const forces = [{ r: pivot, F }, ...ms.map((m) => ({ r: m.at, F: m.F }))];
  let bending = 0, torsion = 0, worst = -1;
  const look = (x: number, upTo: number) => {
    const c = add(pivot, scale(u, x));
    let M = vec3(0, 0, 0);
    for (let i = 0; i < upTo; i++) M = add(M, cross(sub(forces[i]!.r, c), forces[i]!.F));
    const t = dot(M, u), b = length(sub(M, scale(u, t)));
    const eq = Math.hypot(b, Math.sqrt(0.75) * t);
    if (eq > worst) { worst = eq; bending = b; torsion = Math.abs(t); }
  };
  ms.forEach((m, k) => { look(m.s, k + 1); look(m.s, k + 2); });
  look(L, forces.length);
  const all = forces.reduce((s, f) => add(s, f.F), vec3(0, 0, 0));
  const first = ms[0]!;
  const off = length(sub(sub(first.at, pivot), scale(u, dot(sub(first.at, pivot), u))));
  return { ...base, bending, torsion, axialOut: -dot(all, u), mount: { what: ms.map((m) => m.what).join(' and '), along: L > 0 ? first.s / L : 0, off } };
}

/** Which of an arm's legs (pivot → apex) a mount at `at` is on: the nearer (0 or 1). */
export function nearerLeg(at: Vec3, pivots: readonly [Vec3, Vec3], apex: Vec3): 0 | 1 {
  const gap = (p: Vec3) => {
    const d = sub(apex, p), L2 = dot(d, d);
    const s = L2 > 1e-12 ? Math.min(1, Math.max(0, dot(sub(at, p), d) / L2)) : 0;
    return length(sub(at, add(p, scale(d, s))));
  };
  return gap(pivots[1]) < gap(pivots[0]) ? 1 : 0;
}

/**
 * The 1-2-3 load cases (OEM durability: 3 g bump, 2 g braking, 1 g cornering, each with the corner's weight on it) as
 * forces at the contact per newton of static load, in the corner's frame (x outboard, y up, z forward): bump, braking
 * (the road pulls the tire back), cornering each way. Scaled by the rating's safety factor (limit ÷ 3) they are the
 * cases each part is rated for.
 */
export const RATED_CASES: Vec3[] = [vec3(0, 3, 0), vec3(0, 1, -2), vec3(-1, 1, 0), vec3(1, 1, 0)];

/** A tire's force (along its heading, to its left, its load; N) in its corner's frame, from its spin axis there. */
export function tireForceInCorner(spinAxis: Vec3, left: boolean, fx: number, fy: number, load: number): Vec3 {
  const fwd = normalize(cross(spinAxis, Y_AXIS));
  const out = normalize(cross(Y_AXIS, fwd));
  const side = left ? fy : -fy;
  return add(add(vec3(fwd.x * fx, fwd.y * fx, fwd.z * fx), vec3(out.x * side, out.y * side, out.z * side)), vec3(0, load, 0));
}

/** Round 17, R10: a part's worst way to be loaded: the tire force direction (unit, the corner's frame) that loads it most, and how much (N per N). */
export interface WorstDirection { part: string; gain: number; dir: Vec3 }

/**
 * Round 17, R10: per part, the direction of tire force at the contact that loads it most per newton (docs/MATH.md
 * § Tests: breaking). The joints' forces are linear in the force, so three solves (`basis`: under 1 N along x, y and z)
 * give them under any force. The ground can only push up, and sideways only as far as the tire grips: the directions
 * searched are those with |horizontal| ≤ `grip` × vertical (a cone about up; 2: the 1-2-3 braking case, 2 g on 1 g of load, is in it). A coarse sweep of the cone, then each
 * part's best refined by a shrinking local search.
 */
export function worstDirections(basis: JointForce[][], parts: (j: JointForce) => PartForce[], grip = 2): WorstDirection[] {
  if (basis.length !== 3) return [];
  const at = (a: number, b: number): Vec3 => normalize(vec3(a, 1, b));
  const gains = (d: Vec3): Map<string, number> => {
    const m = new Map<string, number>();
    basis[0]!.forEach((j, k) => {
      const lam = j.lambda.map((_, i) => d.x * basis[0]![k]!.lambda[i]! + d.y * basis[1]![k]!.lambda[i]! + d.z * basis[2]![k]!.lambda[i]!);
      for (const p of parts({ name: j.name, lambda: lam })) m.set(p.part, Math.max(m.get(p.part) ?? 0, p.force));
    });
    return m;
  };
  const clamp = (a: number, b: number): [number, number] => {
    const r = Math.hypot(a, b);
    return r > grip ? [(a * grip) / r, (b * grip) / r] : [a, b];
  };
  // (a, b): the horizontal per unit of vertical (x outboard, z forward).
  const best = new Map<string, { gain: number; a: number; b: number }>();
  const note = (a: number, b: number, g: Map<string, number>) => {
    for (const [part, v] of g) { const o = best.get(part); if (!o || v > o.gain) best.set(part, { gain: v, a, b }); }
  };
  note(0, 0, gains(at(0, 0)));
  const rings = 8, spokes = 32;
  for (let i = 1; i <= rings; i++) for (let k = 0; k < spokes; k++) {
    const r = (grip * i) / rings, t = (2 * Math.PI * k) / spokes;
    note(r * Math.cos(t), r * Math.sin(t), gains(at(r * Math.cos(t), r * Math.sin(t))));
  }
  for (const [part, o] of best) {
    let { a, b, gain } = o;
    for (let h = grip / rings / 2; h > 1e-4; h /= 2) {
      let moved = true;
      while (moved) {
        moved = false;
        for (const [da, db] of [[h, 0], [-h, 0], [0, h], [0, -h]] as const) {
          const [na, nb] = clamp(a + da, b + db);
          const v = gains(at(na, nb)).get(part) ?? 0;
          if (v > gain * (1 + 1e-9)) { a = na; b = nb; gain = v; moved = true; }
        }
      }
    }
    best.set(part, { gain, a, b });
  }
  return [...best].map(([part, o]) => ({ part, gain: o.gain, dir: at(o.a, o.b) }));
}

/** Round 17, R10: a tire force direction in words (the corner's frame: x outboard, y up, z forward), its larger parts first: "up 80 %, back 60 %". */
export function directionWords(d: Vec3): string {
  const parts: [number, string][] = [[d.y, d.y >= 0 ? 'up' : 'down'], [d.z, d.z >= 0 ? 'forward' : 'back'], [d.x, d.x >= 0 ? 'out' : 'in']];
  return parts.filter(([v]) => Math.abs(v) >= 0.1).sort((p, q) => Math.abs(q[0]) - Math.abs(p[0])).map(([v, w]) => `${w} ${Math.round(Math.abs(v) * 100)} %`).join(', ');
}
