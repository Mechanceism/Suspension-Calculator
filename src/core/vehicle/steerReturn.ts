/**
 * Round 21, V3: the steering let go mid-turn at speed (docs/MATH.md § Return to center). The user: a caster target isn't
 * how to find the right caster — it should come from how the wheel returns: too much and it overshoots and oscillates,
 * too little and it is slow to come back.
 *
 * The car's turning (a bicycle model: sideslip velocity v and yaw rate r at a speed u, linear tires) with the steering's
 * own motion (the road-wheel angle δ, its inertia, damping and friction), the trail's torque turning the wheels back:
 *
 *     α_f = (v + a r) / u − δ,   α_r = (v − b r) / u,   F_f = −C_f α_f,   F_r = −C_r α_r
 *     m (v̇ + u r) = F_f + F_r,   I_z ṙ = a F_f − b F_r
 *     I_s δ̈ = −(e + t_p) F_f − k_s δ̇ − friction
 *
 * From a steady turn at the check's lateral g, the driver's hands come off (δ̇ = 0): how long until the steering is back
 * within 10 % of where it was (the time), and how far past center it then swings (the overshoot, % of the start). The
 * friction is Coulomb's: it holds the wheel while the trail's torque is under it, so a weak return stops short.
 */

import { engine } from '../../sim/engine';
export interface SteerReturnParams {
  /** Speed (m/s) and the turn's lateral acceleration at release (m/s²). */
  u: number;
  ay: number;
  /** Mass (kg), yaw inertia (kg·m²), the CG to the front and rear axles (m). */
  m: number;
  Iz: number;
  a: number;
  b: number;
  /** Each axle's cornering stiffness (both tires, N/rad). */
  Cf: number;
  Cr: number;
  /** The front's trail, mechanical + pneumatic (m), and the steering's inertia (kg·m²), damping (N·m·s/rad) and friction (N·m), all at the road wheels (both). */
  trail: number;
  inertia: number;
  damping: number;
  friction: number;
  /** The road wheels' lock (rad; 0 or missing: 0.7): a wheel that runs away stops there (round 40, X10). */
  lock?: number;
}

export interface SteerReturn {
  /** Time back within 10 % of the start (s; Infinity: not within the check's 5 s). */
  time: number;
  /** Past center after it, % of the start. */
  overshoot: number;
  /** Where it stopped (friction) or was at the end, % of the start. */
  rest: number;
  /** The road-wheel angle at release, rad. */
  delta0: number;
  /**
   * The trail's torque at release toward center, as a multiple of the friction (over 1: it starts back; −1 to 1: the
   * friction holds it; under −1: it turns further in). What the goal reads when the wheel doesn't come back (returnTimeValue).
   */
  pull: number;
  /** Round 40, X10: it ran away to the lock (negative trail pulls it outwards) and stayed there. */
  toLock?: boolean;
}

/**
 * Round 21: the *Back to center* goal's reading (s): the time back; not back within the check, 5 + where it ended ÷ 10
 * plus 10 × how far the trail's pull at release is short of the friction (0 once it beats it). The last part gives a
 * wheel the friction holds a slope toward more trail (else every caster short of moving it read the same, and the
 * optimizer, freeing 33 points on the default car, saw nothing to follow). It meets the other readings at pull ±1.
 * Round 40, X10: at most 40 (where it ended counts up to 200 %, 5 more at the lock): a runaway had read 10⁴⁰.
 */
export const returnTimeValue: (r: SteerReturn) => number = engine('returnTimeValue');

export const steerReturn: (q: SteerReturnParams) => SteerReturn | null = engine('steerReturn');
