/**
 * Round 18, S9: a drift's steady state, worked out ahead (docs/MATH.md § Starting a drift). In a turn of radius R with the
 * car's sideslip β (the rear out: the car points into the turn by β more than it moves), at a steady speed V:
 *
 *   the yaw rate r = V / R, the acceleration V² / R toward the turn's centre (across the car's motion): in the car's frame
 *   a_x = (V² / R)·sin β forward, a_y = (V² / R)·cos β to the inside;
 *   no yaw moment: the fronts' side force F_yf·cos δ·a = the rears' F_yr·b, and m·a_y = F_yr + F_yf·cos δ, so
 *     F_yr = m·a_y·a / L,  F_yf·cos δ = m·a_y·b / L;
 *   along the car: the rears' drive force F_xr = m·a_x − F_yf·sin δ (a countersteered front's side force pushes forward);
 *   the rears saturated by it, as the world model's tires are (their side force within the grip keeps √(1 − (F_x / peak)²)
 *     of their side force at their slip angle): (F_xr / P_x)² + (F_yr / F_y(α_r))² = 1, α_r = atan(tan β + b / (R cos β));
 *   the fronts within their grip at their slip angle α_f (inverted from their curve), steered to their motion less it:
 *     countersteer δ_c = atan(tan β − a / (R cos β)) − α_f (+ away from the turn).
 *
 * The loads with the forward acceleration (N_r = m (g·a + a_x·h) / L), each axle's two tires alike. V comes from the rears'
 * limit (the forces grow as V²: V² ← V² ÷ the ellipse's value, a few rounds). Not held: no driven rears, the fronts past
 * their grip (they can't hold the nose), the rears not pushed at all (too small an angle: a grip turn), the engine short
 * of the push at that speed, or more countersteer than the steering has.
 */
import { call, engine, keepIn, Kept, sentAs } from '../../sim/engine';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import type { TireGrip } from '../tire/magicFormula';
import type { PlanCar } from './plan';
import { planCarKept } from './run';

/** The car for a drift's steady state, as the engine keeps it. */
export interface DriftCar {
  /** kg; m (wheelbase), m (the CG behind the front axle), m (the CG's height). */
  mass: number;
  wheelbase: number;
  toFront: number;
  cgHeight: number;
  drivenRear: boolean;
  /** Each rear tire's grip as the world model has it, and its pressure (kPa). */
  rear: { grip: TireGrip; pressure?: number };
  /** The most the front wheels steer, rad (none: not checked). */
  lock?: number;
  rollingResistance: number;
}

export interface DriftState {
  /** The sideslip held, rad (magnitude). */
  beta: number;
  /** Speed, m/s. */
  v: number;
  /** The front wheels' angle away from the turn, rad (< 0: still into it). */
  countersteer: number;
  /** The rears' drive force, N (both), and their side force, N. */
  push: number;
  rearSide: number;
  /** The fronts' side force against their peak (0–1). */
  frontUse: number;
  /** S11: of the push, what holds the speed against the drag and the rolling resistance, N. */
  resist: number;
  /**
   * Round 21, V5: the largest sideslip the steering's full lock still holds in this turn, rad (≥ beta; driftPlan sets it,
   * when the lock is known): how far past the angle the rear may swing on the way in and still be caught.
   */
  catch?: number;
}
/** Not held at the angle asked: why, and the largest angle (whole degrees, ≥ 2°) this car holds in that turn, if any. */
export type DriftPlan = DriftState | { why: string; beta: number; most?: DriftState };
export const canDrift = (d: DriftPlan | undefined | null): d is DriftState => !!d && !('why' in d);
/** Round 18, S11: the least angle the driver aims for in place of one it can't hold (rad); below it, not committed to. */
export const DRIFT_AIM_MIN = (5 * Math.PI) / 180;
/** S11: the share of the steering's lock a steady drift may use: the rest kept to catch it with (the user's car at 14° of its 15° spun). */
export const LOCK_SHARE = 0.75;
/** The steady drift the driver aims for: the one asked when held, else the most it holds there (DRIFT_AIM_MIN or more), else none. */
export function driftAim(d: DriftPlan | undefined | null): DriftState | null {
  if (canDrift(d)) return d;
  return d && d.most && d.most.beta >= DRIFT_AIM_MIN ? d.most : null;
}

/** The car for the solver: the planner's car (mass, CG, wheelbase, load share, powertrain) and each axle's tires as the world model has them. */
export function driftCarOf(p: VehicleProblem, asm: AssembledVehicle, car: PlanCar): DriftCar {
  const make = () => call<{ data: DriftCar; id: number }>('driftCarOf', [p, asm, planCarKept(car)]);
  const { data, id } = make();
  return sentAs(data, new Kept(id, () => make().id));
}
/** The same car with another steering lock (rad), an engine that pushes this much at any speed (N), or without drag (the air's and the tires' rolling). */
export function driftCarWith(c: DriftCar, o: { lock?: number; push?: number; noDrag?: boolean }): DriftCar {
  return sentAs({ ...c, ...(o.lock !== undefined ? { lock: o.lock } : {}), ...(o.noDrag ? { rollingResistance: 0 } : {}) }, keepIn('driftCarWith', c, o));
}

/** The steady drift at sideslip β (rad) in a turn of radius R (m). */
export const driftSteady: (c: DriftCar, R: number, beta: number) => DriftPlan = engine('driftSteady');

/** The steady drift at β (rad) in a turn of radius R, else why not and the most it holds there (down a degree at a time). */
export const driftPlan: (c: DriftCar, R: number, beta: number) => DriftPlan = engine('driftPlan');

/** The plan in words: "25° at 32 km/h: 12° of countersteer, the rears pushing 2.1 kN" or why it can't be held. */
export const driftText: (d: DriftPlan) => string = engine('driftText');
