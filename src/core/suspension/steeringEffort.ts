/**
 * Steering effort at the steering wheel (docs/MATH.md § Steering effort), for the optimizers' goals.
 *
 * By virtual work through the corner's own steering kinematics, a torque T about the steering axis needs
 *   T_sw = T · dθ/dθ_sw        dθ = the knuckle's rotation about the steering axis, dθ_sw = steering-wheel angle
 * with dθ/dθ_sw = (dθ / d input) · c / 2π (c = steering input per steering-wheel turn: rack mm or arm deg),
 * so racks, steering arms and center links are treated alike. Both front wheels count (× 2):
 * - **Parking:** the patch twisted about the steering axis's ground point against friction μ
 *   (`parkingTorque`). Grows with the scrub radius: a large one drags the patch round a circle.
 * - **At speed:** the side force at a lateral acceleration a, F = a · F_z per wheel (the inside wheel's lower
 *   load and the outside wheel's higher one add up to 2 × static), acting the pneumatic trail behind the
 *   patch, about the axis: mechanical + pneumatic trail (and the axis's tilt). Measured straight ahead at
 *   ride height, where the vertical-load (jacking) torques of the two sides cancel.
 */
import { engine } from '../../sim/engine';
import type { CornerInputs, CornerState, DoubleWishboneGeometry } from './doubleWishbone';
import type { Poses } from '../solver/system';
import type { TireProfile } from '../tire/geometry';
import type { TireForceModel } from '../tire/model';
import type { SteerSystem } from '../tests/steerTorque';

export interface EffortSpec {
  /** Steering input per steering-wheel revolution at center: rack mm/rev (steering arm: arm deg/rev). */
  cFactor: number;
  /** Tire friction for parking. */
  mu: number;
  /** Static tire load, N. */
  load: number;
  /** Lateral acceleration for the at-speed effort, g. */
  lateralG: number;
  /** Pneumatic trail, mm (the side force acts this far behind the patch). */
  pneumaticTrail: number;
  /** Tire: the patch for the parking torque (without one, the rigid contact point). */
  tire?: { profile: TireProfile; model: TireForceModel };
  /**
   * Round 21, V1: power steering. Given, the parking and at-speed efforts are what's left for the driver (steerTorque.ts
   * driverShare): parking at its rated steering-wheel speed and standing still; at speed at 100 km/h (its taper there).
   */
  assist?: SteerSystem;
}

export interface SteeringEffort {
  /** Steering-wheel torque to turn both front wheels at standstill, N·m. */
  parking: number;
  /**
   * Round 16, R4: the torque at the steering wheel that turns both front wheels back to center (+ = back to center,
   * N·m). `slow`: the weight lift — steered a quarter turn of the steering wheel, the front of the car rises (KPI, with
   * caster and scrub); its weight pushes the wheels back. `speed`: the side force at the check's lateral g on the
   * mechanical trail alone (no pneumatic trail: what the geometry gives), null when that g is 0. Only when asked.
   */
  recenter?: { slow: number; speed: number | null };
  /** Steering-wheel torque to hold both front wheels at the lateral g, N·m. */
  atSpeed: number;
  /** Knuckle rotation about the steering axis per steering-wheel rotation, at center. */
  ratio: number;
  /** Round 21, V1: with power steering, the efforts without it (parking and atSpeed are then the driver's share). */
  unassisted?: { parking: number; atSpeed: number };
}

interface Solvable { solve(inputs: CornerInputs, initial?: Poses): CornerState; geometry: DoubleWishboneGeometry }

/** Steering effort of a corner design at `state` (ride height, straight ahead). null when it can't steer. */
export const steeringEffort: (corner: Solvable, state: CornerState, s: EffortSpec, recenter?: boolean) => SteeringEffort | null = engine('steeringEffort');

/** Round 21: the tire friction the tie rod's steering case turns the wheels against at standstill (a dry road, rubber). */
export const PARK_RATE_MU = 1;

/**
 * Round 21 (V6's gap): the tie rod's force (N) in the steering case — the wheel turned at standstill on a dry road
 * (PARK_RATE_MU), the patch twisted about the steering axis, the parking torque above. That is what sizes a real tie
 * rod; the 1-2-3 load cases barely load one on a design with little scrub or trail (it then had no rating and its
 * overloads went unjudged). By virtual work the rack's push for this wheel is the parking torque at the steering wheel
 * for both wheels ÷ 2 × 2π ÷ c (c: rack m per steering-wheel turn); along the tie rod it is that ÷ |cos| of the tie rod's
 * angle to the rack's travel (no less than 0.2). Rack steering only (a steering arm's input is an angle): else null.
 * `load`: the corner's static tire load (N); with a tire, its patch (else the rigid contact point).
 */
export const tieRodParkingForce: (corner: Solvable, state: CornerState, s: { cFactor: number; load: number; tire?: EffortSpec['tire']; mu?: number }) => number | null = engine('tieRodParkingForce');

