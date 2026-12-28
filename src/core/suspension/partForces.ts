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
import { engine } from '../../sim/engine';
import { type Vec3, vec3 } from '../math/vec3';

/** One part's force, N. */
export interface PartForce { part: string; force: number }

// ---------------------------------------------------------------------------------------------
// Round 23, step 1: each part's load with its sign and its direction kept (strength.ts PartLoad). jointForces solves
// Jᵀλ = −Gᵀ F (its f holds −F), so the relations act on the bodies as +Jᵀλ, holding the applied F: for a rod
// (|a − b| − L) that is +λ along b → a on a, so λ > 0 pushes its ends apart — the rod is pushed (compression); for a
// ball joint (a − b), +λ on a and −λ on b; for a frame hinge (chassis → body: b₁ − a₁ at its first point, then
// (b₂ − a₂)·e₁, ·e₂ across the axis at its second), +λ on the body at each point. (Checked: bump pushes the coilover,
// a cornering force pushing the tire in pushes the lower arm and pulls the upper — tests/strength.test.ts.)

/**
 * The 1-2-3 load cases (OEM durability: 3 g bump, 2 g braking, 1 g cornering, each with the corner's weight on it) as
 * forces at the contact per newton of static load, in the corner's frame (x outboard, y up, z forward): bump, braking
 * (the road pulls the tire back), cornering each way. Scaled by the rating's safety factor (limit ÷ 3) they are the
 * cases each part is rated for.
 */
export const RATED_CASES: Vec3[] = [vec3(0, 3, 0), vec3(0, 1, -2), vec3(-1, 1, 0), vec3(1, 1, 0)];

/** A tire's force (along its heading, to its left, its load; N) in its corner's frame, from its spin axis there. */
export const tireForceInCorner: (spinAxis: Vec3, left: boolean, fx: number, fy: number, load: number) => Vec3 = engine('tireForceInCorner');

/** Round 17, R10: a tire force direction in words (the corner's frame: x outboard, y up, z forward), its larger parts first: "up 80 %, back 60 %". */
export function directionWords(d: Vec3): string {
  const parts: [number, string][] = [[d.y, d.y >= 0 ? 'up' : 'down'], [d.z, d.z >= 0 ? 'forward' : 'back'], [d.x, d.x >= 0 ? 'out' : 'in']];
  return parts.filter(([v]) => Math.abs(v) >= 0.1).sort((p, q) => Math.abs(q[0]) - Math.abs(p[0])).map(([v, w]) => `${w} ${Math.round(Math.abs(v) * 100)} %`).join(', ');
}
