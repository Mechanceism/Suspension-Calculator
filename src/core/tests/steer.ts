/**
 * Steering for a turn (Phase A): the road-wheel angle a turn of radius R needs, and the rack travel that
 * gives it with the car's own steering kinematics.
 *
 *   ideal (low speed, Ackermann) road-wheel angle   δ = atan(wheelbase ÷ R)
 *
 * The steered axle's angle is the mean of its two wheels' heading change from straight ahead, each found
 * by solving the corner with the rack moved (the left corner's rack moves +r, the mirrored right corner's
 * −r, the same convention as the Vehicle view). The rack travel is found by a secant search on that
 * curve; a turn that needs more than the rack limit can't be driven (Steering lock check).
 * At speed the tires run at slip angles, so the steering needs the slip difference on top (bicycle model):
 *   δ = atan(wheelbase ÷ R) + (α_front − α_rear)        more front slip = understeer = more steering
 * The slip angles come from the tire grip model at the solved state (`extra`).
 */
import { engine } from '../../sim/engine';
import type { DoubleWishbone } from '../suspension/doubleWishbone';
import type { CornerId } from '../vehicle/vehicle';
import type { PathKind } from './segments';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';

export interface SteeringSpec {
  /** Which corners steer. */
  steered: Partial<Record<CornerId, boolean>>;
  /** Rack travel limit, ± mm. */
  rackLimit: number;
  /** Rack travel per steering-wheel revolution, mm (steering arm: arm degrees per revolution). At center. */
  cFactor: number;
  /** Variable ratio (geared cam / variable-ratio rack): the same at full lock; omitted or ≤ 0 = constant. */
  cFactorLock?: number;
  /**
   * Measured ratio: steering-wheel angle (deg) vs input (rack mm or arm deg) from center out (mirrored for the
   * other way). When given (2+ pairs) it replaces cFactor / cFactorLock: linear between the pairs, the end
   * slopes beyond them.
   */
  curve?: { wheel: number; input: number }[];
  /**
   * Round 24, W7: corners on a rack of their own (a second Steering node, on the same steering wheel — e.g. a rear rack
   * for four-wheel steering): its travel per mm of the first rack (its ratio ÷ the first's; negative: the other way),
   * held within its own ± limit (mm). Absent (or a corner not listed): the first rack.
   */
  racks?: Partial<Record<CornerId, { scale: number; limit: number }>>;
  /**
   * W7: each steered corner's power steering assist (W; 0: by hand), from the Power steering node it's wired through.
   * Absent: the steering system's one assist for all.
   */
  assist?: Partial<Record<CornerId, number>>;
}

/** W7: a corner's own rack travel (mm, the left corner's convention) at the first rack's travel. */
export const cornerRack: (s: Pick<SteeringSpec, 'racks'>, id: CornerId, rack: number) => number = engine('cornerRack');

type RatioSpec = Pick<SteeringSpec, 'cFactor' | 'cFactorLock' | 'rackLimit' | 'curve'>;

/** A usable curve: from center (0, 0) out, both columns increasing; null when there isn't one. */
function curveOf(s: RatioSpec): { wheel: number[]; input: number[] } | null {
  const c = s.curve;
  if (!c || c.length < 1) return null;
  const pts = [{ wheel: 0, input: 0 }, ...c.filter((p) => p.wheel > 0 && p.input > 0)].sort((a, b) => a.wheel - b.wheel);
  for (let i = 1; i < pts.length; i++) if (!(pts[i]!.input > pts[i - 1]!.input) || !(pts[i]!.wheel > pts[i - 1]!.wheel)) return null;
  return pts.length >= 2 ? { wheel: pts.map((p) => p.wheel), input: pts.map((p) => p.input) } : null;
}

/** Parse "wheel°, input" pairs, one per line (or ';'); returns the pairs and any lines that couldn't be read. */
export function parseSteerCurve(text: string): { curve: { wheel: number; input: number }[]; bad: string[]; ok: boolean } {
  const curve: { wheel: number; input: number }[] = [];
  const bad: string[] = [];
  for (const line of text.split(/[\n;]+/).map((l) => l.trim()).filter(Boolean)) {
    const m = /^(-?\d+(?:\.\d+)?)\s*[, \t]\s*(-?\d+(?:\.\d+)?)$/.exec(line);
    if (!m) { bad.push(line); continue; }
    curve.push({ wheel: Math.abs(Number(m[1])), input: Math.abs(Number(m[2])) });
  }
  return { curve, bad, ok: !!curveOf({ cFactor: 1, rackLimit: 1, curve }) };
}

/**
 * Steering-wheel angle (deg) for a steering input (rack mm or arm deg). The input per wheel revolution goes
 * from cFactor at center to cFactorLock at full lock, linearly with |input| / limit:
 *   c(r) = c0 + (c1 − c0)·|r|/L,   θ_sw(r) = 360 · ∫ dr / c(r) = 360 · L / (c1 − c0) · ln(c(r) / c0)
 */
export const steeringWheelAngle: (input: number, s: RatioSpec) => number = engine('steeringWheelAngle');

/** Inverse of steeringWheelAngle: the steering input for a steering-wheel angle (deg). */
export const inputForWheelAngle: (sw: number, s: RatioSpec) => number = engine('inputForWheelAngle');

/** Input per steering-wheel revolution at an input (the local ratio), rack mm/rev or arm deg/rev. */
export const inputPerRev: (input: number, s: RatioSpec) => number = engine('inputPerRev');

export interface SteerNeed {
  /** Rack travel the turn needs, mm (+ = toward the left; the left corner's rack input). */
  rack: number;
  /** Rack travel used (clamped to the limit), mm. */
  rackUsed: number;
  /** Mean road-wheel angle the turn needs, deg (+ = left), slip included. */
  wheelAngle: number;
  /** Part of it from the tires' slip angles (front − rear), deg (+ = understeer). */
  slip: number;
  /** Mean road-wheel angle at full lock in the turn's direction, deg (magnitude). */
  maxAngle: number;
  /** Steering-wheel angle for the needed rack travel, deg. */
  steeringWheel: number;
  limit: number;
  /** Needs more than the rack limit (or the steering can't reach it at all). */
  over: boolean;
  /**
   * Over time: the driver is steering mostly to get back to the line (m off it, + = left), not for the turn
   * itself; `turnAngle` is what the turn alone needs at the road wheels, deg (no slip).
   */
  offLine?: number;
  turnAngle?: number;
  /** No steered wheels (or the rack doesn't turn them). */
  none: boolean;
}

/**
 * Rack travel for a turn on an assembled car (`extra`: the slip angles' share, front − rear, rad). Null for a straight,
 * or without steering data.
 */
export const steerForTurn: (p: VehicleProblem, asm: AssembledVehicle, path: PathKind, radius: number, extra?: number) => SteerNeed | null = engine('steerForTurnOf');

export interface FullLock {
  /** Rack travel each way, mm. */
  rack: number;
  /** Road-wheel angles at full lock, rad: the wheel on the inside of the turn and on the outside. */
  inside: number;
  outside: number;
}

/**
 * Rack travel each way from a measured road-wheel angle of one front wheel:
 *   'span'   = the angle from full lock one way to full lock the other (inside + outside angle)
 *   'inside' = from straight ahead to full lock, the wheel on the inside of the turn
 * using the corner's own steering kinematics (bisection on the rack travel). null if it can't reach it.
 */
export const rackForWheelAngle: (corner: DoubleWishbone, angle: number, mode: 'span' | 'inside') => FullLock | null = engine('rackForWheelAngle');
