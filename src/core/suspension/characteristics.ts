/**
 * Suspension characteristics from a solved corner state (L2).
 * Definitions and sign conventions: docs/MATH.md § L2. Angles in radians, lengths in mm.
 *
 * Kinematic mode: the chassis is fixed and level, so the ground is the horizontal plane through
 * the rigid-tire contact point.
 */
import { call, engine } from '../../sim/engine';
import { cross, dot, length, normalize, scale, type Vec3 } from '../math/vec3';
import type { Line } from '../math/geom';
import type { CornerState, CornerPoints } from './doubleWishbone';

export interface Characteristics {
  /** + = top of wheel leans outboard. */
  camber: number;
  /** + = toe-in (front of wheel points inboard). */
  toe: number;
  /** + = top of steering axis leans rearward. */
  caster: number;
  /** + = top of steering axis leans inboard. */
  kpi: number;
  /** Kingpin offset at ground. + = axis meets ground inboard of the contact point. */
  scrubRadius: number;
  /** Caster trail at ground. + = axis meets ground ahead of the contact point. */
  mechanicalTrail: number;
  /** + = axis inboard of the wheel center, at wheel-center height. */
  kingpinOffsetAtWheelCenter: number;
  /** + = axis ahead of the wheel center, at wheel-center height. */
  casterOffsetAtWheelCenter: number;

  wheelCenter: Vec3;
  contactPoint: Vec3;
  groundY: number;
  /** Contact point X (half track for a symmetric pair). */
  halfTrack: number;

  steeringAxis: Line;
  steeringAxisAtGround: Vec3 | null;

  /**
   * Instant axis of the upright's motion (rack held). Double wishbone: the two arm planes' intersection;
   * MacPherson: the lower-arm plane and the plane through the strut top normal to the strut; multilink:
   * the planes through the two virtual steering pivots normal to their velocities (from the links). null = at infinity.
   */
  instantAxis: Line | null;
  /** Front-view IC (on the transverse plane through the contact point). null = at infinity. */
  frontViewIC: Vec3 | null;
  /** Front-view swing arm: contactPoint.x − IC.x. + = IC inboard. ±Infinity when parallel. */
  fvsa: number;
  /** Side-view IC (on the longitudinal plane through the wheel center). null = at infinity. */
  sideViewIC: Vec3 | null;
  /** Side-view swing arm: contactPoint.z − IC.z. + = IC behind. ±Infinity when parallel. */
  svsa: number;
  /** Roll center height above ground, assuming a mirrored opposite corner. null = undefined. */
  rollCenterHeight: number | null;
  /** Side-view angle of the contact point → SVIC line (anti-dive with outboard brakes). */
  antiAngleContact: number;
  /** Side-view angle of the wheel center → SVIC line (inboard brakes / drive). */
  antiAngleWheelCenter: number;

  damperLength?: number;
}

export const characteristics: (state: CornerState) => Characteristics = engine('characteristics');

/**
 * Instantaneous screw axis of the upright held by five links (rack fixed): its twist (ω, v) keeps every
 * link's length, d_i · (v + ω × q_i) = 0 with d_i = q_i − c_i, five equations in six unknowns, so the
 * twist is their null vector (cofactors). Axis through ω × v / |ω|² along ω; null when the upright only
 * translates (axis at infinity).
 */
export const screwAxis = (p: CornerPoints): Line | null => {
  const t = call<{ w: Vec3; v: Vec3 } | null>('screwAxis', [p]);
  if (!t) return null;
  const w = length(t.w), n = Math.max(w, length(t.v) / 1000);
  return n === 0 || w < 1e-9 * n ? null : { point: scale(cross(t.w, t.v), 1 / dot(t.w, t.w)), dir: normalize(t.w) };
};

/** Anti-dive / anti-squat percentage: tan(θ) · (wheelbase / CG height) · force fraction · 100. */
export const antiPercent = (theta: number, wheelbase: number, cgHeight: number, fraction: number): number =>
  Math.tan(theta) * (wheelbase / cgHeight) * fraction * 100;

export const deg = (rad: number): number => (rad * 180) / Math.PI;
export const rad = (degrees: number): number => (degrees * Math.PI) / 180;
