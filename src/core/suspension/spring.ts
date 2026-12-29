/**
 * Spring and load-driven equilibrium for a corner (L5, docs/MATH.md § L5).
 *
 * First version: a coilover between a chassis mount and a mount on one control arm (option 1).
 * The spring is described only by its two mount points, so a pushrod/rocker layout (option 2)
 * can supply the same two points from a rocker body later.
 *
 * Virtual work links the spring to the wheel. With L the spring length and y_c the contact-point
 * height (both functions of travel):
 *   motion ratio      MR = −dL / dy_c        (spring compression per mm of wheel travel)
 *   wheel force       F_w = F_spring · MR    (vertical force at the contact patch)
 *   wheel rate        k_w = dF_w / dy_c      (≈ k · MR² when MR is constant)
 * Equilibrium under a sprung corner load W_s: find the travel where F_w = W_s.
 */
import { engine } from '../../sim/engine';
import { distance } from '../math/vec3';
import type { DoubleWishbone, DoubleWishboneGeometry, CornerState } from './doubleWishbone';
import type { Poses } from '../solver/system';

export interface SpringSpec {
  /** N/mm */
  readonly rate: number;
  /** Unloaded length between mounts, mm. */
  readonly freeLength: number;
  /** Mount-to-mount length at which the bump stop starts to compress, mm (optional). */
  readonly bumpStopLength?: number;
  /** Bump-stop rate once engaged, N/mm. */
  readonly bumpStopRate?: number;
  /**
   * Round 18, S7: what the bump stop is (the world model's runs): elastic (all its energy back; the default), rubber /
   * urethane (hysteresis: about half back), hydraulic (a damper over its travel; its rate the gas spring that returns it).
   */
  readonly bumpStopKind?: BumpStopKind;
  /** A hydraulic bump stop's damping, N·s/m (along the damper). */
  readonly bumpStopDamping?: number;
}
export type BumpStopKind = 'elastic' | 'rubber' | 'hydraulic';

/** Compression-only spring force plus bump stop, N (spring gives 0 when longer than free length). */
export const springForce: (spec: SpringSpec, length: number) => number = engine('springForce');

export interface TravelLimits {
  /** Droop limit (negative travel, mm) where the damper is fully extended; null if not reached. */
  droop: number | null;
  /** Bump limit (positive travel, mm) where the damper is fully compressed; null if not reached. */
  bump: number | null;
}

/**
 * Wheel-center travel at which the mount-to-mount length reaches the damper's fully extended
 * (`maxLength`) and fully compressed (`minLength`) lengths. Searches up to ±`searchRange` mm.
 */
export const damperTravelLimits: (corner: DoubleWishbone, minLength: number, maxLength: number, rack?: number, searchRange?: number) => TravelLimits = engine('damperTravelLimits');

export function springLength(state: CornerState): number | null {
  const p = state.points;
  return p.damperChassis && p.damperArm ? distance(p.damperChassis, p.damperArm) : null;
}

export interface WheelLoad {
  travel: number;
  state: CornerState;
  length: number;
  springForce: number;
  motionRatio: number;
  /** Vertical force the spring supports at the contact patch, N (a second spring's share in it). */
  wheelForce: number;
  /** The second spring's push, N (a corner that has one). */
  secondForce?: number;
}

/** The second spring / damper's length now, mm (null: none). */
export function secondLength(state: CornerState): number | null {
  const p = state.points;
  return p.secondChassis && p.secondArm ? distance(p.secondChassis, p.secondArm) : null;
}
/** The second spring's push at a length, N (it only pushes; a damper alone: 0). */
export const secondForceAt = (g: DoubleWishboneGeometry, L: number | null): number => {
  const u = g.second;
  return L === null || !u?.springRate || u.freeLength === undefined ? 0 : Math.max(0, u.springRate * (u.freeLength - L));
};

/** Spring state and wheel force at a wheel-center travel (uses ±h solves for the motion ratio). */
export const wheelLoadAt: (corner: DoubleWishbone, spec: SpringSpec, travel: number, rack?: number, warm?: Poses, h?: number) => WheelLoad = engine('wheelLoadAt');

export type EquilibriumStatus = 'ok' | 'droop-limit' | 'bump-limit';

export interface Equilibrium {
  status: EquilibriumStatus;
  /** Equilibrium wheel-center travel (or the limit reached), mm. */
  travel: number;
  load: WheelLoad;
  /** Wheel rate at the equilibrium, N/mm. */
  wheelRate: number;
}

/**
 * Travel at which the spring carries `sprungLoad` (N) at the contact patch, searched within
 * `range` (mm of wheel-center travel). Reports a limit when the load can't be balanced in range.
 */
export const solveEquilibrium: (corner: DoubleWishbone, spec: SpringSpec, sprungLoad: number, range: [number, number], rack?: number, guess?: number) => Equilibrium = engine('solveEquilibrium');

/** Free length that puts the equilibrium exactly at `travel` (default: design position) for `sprungLoad`. */
export const fitFreeLength: (corner: DoubleWishbone, rate: number, sprungLoad: number, travel?: number, rack?: number) => number = engine('fitFreeLength');

export interface RideMetrics {
  /** Wheel rate in series with the tire, N/mm. */
  rideRate: number;
  /** Sprung natural frequency, Hz. */
  frequency: number;
}

/** Ride rate and natural frequency. `tireRate` = Infinity for a rigid tire; mass in kg. */
export const rideMetrics: (wheelRate: number, tireRate: number, sprungMass: number) => RideMetrics = engine('rideMetrics');

/**
 * Damping ratio of a corner (quarter-car, sprung mass): ζ = c_wheel / (2·√(k·m)), with the damper rate
 * moved to the wheel by the motion ratio squared (c_wheel = c·MR²), k the ride rate (wheel rate in
 * series with the tire, N/mm) and m the sprung corner mass (kg). Typical: 0.25–0.4 ride, 0.6–0.7 handling.
 */
export const dampingRatio: (dampingNsPerM: number, motionRatio: number, rideRateNPerMm: number, sprungMassKg: number) => number = engine('dampingRatio');

/** Damper rate (N·s/m) that gives a damping ratio ζ (inverse of dampingRatio). */
export const dampingForRatio: (zeta: number, motionRatio: number, rideRateNPerMm: number, sprungMassKg: number) => number = engine('dampingForRatio');
