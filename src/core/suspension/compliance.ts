/**
 * Compliance steer and camber (docs/MATH.md § Compliance): how much the knuckle turns under the tire's
 * forces when the arms' frame pivots are rubber bushings instead of perfect hinges.
 *
 * At a solved position, each frame pivot (a hinge between the frame and an arm) becomes two springs, one at
 * each of its axis points, stiff `axial` along the axis and `radial` across it; every other joint stays
 * rigid (ball joints, rods, the tie rod with the rack held, the wheel center held at its height by the
 * travel). Small motions x of the moving bodies (a translation and rotation each) then satisfy
 *
 *   [ K   Jᵀ ] [x]   [f]        K = Σ Gᵀ (k_r I + (k_a − k_r) u uᵀ) G   (bushing springs; G maps x to the point's motion)
 *   [ J   0  ] [λ] = [0]        J = the rigid joints' Jacobian; f = the tire force at the contact point
 *
 * and the knuckle's rotation gives the change in toe and camber per kN.
 */
import type { Vec3 } from '../math/vec3';

/**
 * A rubber mount between the frame and a moving body: a hinge (p1, p2 on its axis: a spring at each, axial along it,
 * radial across), a link's ends (round 17, R9: `along` the link from its frame end, a spring of half the radial rate —
 * the two end bushings in series — at p1 on the body), or a point (a rubber ball mount, the radial rate every way).
 */
export interface Bushing { name: string; body: string; p1: Vec3; p2?: Vec3; along?: Vec3 }
export interface BushingStiffness { radial: number; axial: number }

/** Toe and camber change (deg) for a force (N) at the contact point. */
export interface ComplianceResult { toe: number; camber: number }

/** Typical rubber arm bushings, N/mm. */
export const DEFAULT_BUSHING: BushingStiffness = { radial: 5000, axial: 1500 };
