/**
 * Shimmy and death wobble (round 3, R8; docs/MATH.md § Shimmy): whether the steered wheels' oscillation
 * about their steering axes dies out or grows at a speed.
 *
 * States (SI, knuckle angles): ψ the front wheels' steer about their axes (both together through the tie
 * rod), θ the steering wheel's angle seen at the knuckles (its inertia I_sw / ratio²), F the two tires'
 * side force (lagging the slip by the relaxation length σ), and for a solid axle φ its tramp (roll about
 * the car's length) coupled by the spinning wheels' gyroscopic moment g = 2 I_spin u / R.
 *
 *   I_k ψ̈ = −k_d ψ̇ − c_s (ψ − θ) − (e + t_p) F + g φ̇            (e mechanical, t_p pneumatic trail)
 *   I_θ θ̈ = −k_h θ̇ − c_h θ + c_s (ψ − θ)                          (hands off: c_h = k_h = 0)
 *   (σ / u) Ḟ = −F + C (ψ + e ψ̇ / u − h φ̇ / u)                     (C both tires' cornering stiffness)
 *   I_φ φ̈ = −k_φ φ̇ − c_φ φ + h F − g ψ̇                           (h the axle's roll-axis height)
 *
 * The slip is the wheel's heading less the contact's sideways motion: the contact sits e behind the steering
 * axis (steering swings it the other way) and h below the axle's roll axis (tramp swings it sideways).
 * Small motions: ẋ = A x; the eigenvalues give each mode's damping ratio ζ = −Re λ / |λ|; a mode with
 * Re λ > 0 grows (shimmy). Free play (worn parts) can't be linear: for the scan it becomes the dead-zone's
 * describing-function stiffness at an oscillation of twice the play; the time simulation (`shimmyKick`)
 * keeps the real dead zone and kicks the wheels.
 */

import { engine } from '../../sim/engine';
export interface ShimmyParams {
  /** Mechanical and pneumatic trail, m. */
  trail: number;
  pneumaticTrail: number;
  /** Relaxation length, m; both front tires' cornering stiffness, N/rad. */
  relaxation: number;
  cornering: number;
  /** Both knuckle + wheel assemblies about their steering axes, kg·m². */
  knuckleInertia: number;
  /** Steering wheel's inertia seen at the knuckles (I_sw / ratio²), kg·m². */
  wheelInertia: number;
  /** Steering-system stiffness between knuckles and steering wheel, at the knuckles (N·m/rad), its free play (rad). */
  stiffness: number;
  freePlay: number;
  /** Steering damper at the knuckles, N·m·s/rad (plus the system's own friction). */
  damper: number;
  /** Driver's hands on the steering wheel, at the knuckles (0 = hands off, the worst case). */
  hands?: { stiffness: number; damping: number };
  /** Kingpin offset at the wheel center, m (the lever of a wheel imbalance's shake). */
  kingpinOffset?: number;
  /** Spin inertia per wheel (kg·m²) and rolling radius (m), for the gyroscopic coupling. */
  spinInertia: number;
  radius: number;
  /** Solid axle: its tramp inertia, stiffness and damping (about the car's length) and roll-axis height (m). */
  axle?: { inertia: number; stiffness: number; damping: number; height: number };
}

/** The worn condition: free play and the stiffness / damping left (shares). */
export interface Wear { freePlay: number; stiffness: number; damper: number }

/** Dead zone of half-width b as a spring at oscillation amplitude A: its describing-function stiffness ÷ c. */
export const deadZoneGain: (b: number, A: number) => number = engine('deadZoneGain');

/** The worn parameters (free play as a describing-function stiffness at twice the play). */
export const wornParams: (p: ShimmyParams, w: Wear) => ShimmyParams = engine('wornParams');

export interface Complex { re: number; im: number }

export interface ShimmyAt {
  speed: number;
  /** Least damping ratio of the oscillating modes (< 0 = one grows) and its frequency, Hz. */
  zeta: number;
  frequency: number;
}

/**
 * Shimmy's band: the wheels against the steering system, ≈ 4–25 Hz (death wobble ≈ 5–10 Hz). Slower modes
 * (the whole steering swinging with the steering wheel) are the car's own steering response, which this
 * model can't judge: it holds the car's path straight (no body yaw / sideways motion).
 */
export const SHIMMY_MIN_HZ = 3;

export interface ShimmyScan {
  points: ShimmyAt[];
  /** Least damping over the speeds, where (m/s), and the lowest speed a mode grows at (null = none). */
  minZeta: number;
  worstSpeed: number;
  onset: number | null;
}

/** Scan speeds from `from` to `to` (m/s) in `steps`. */
export const shimmyScan: (p: ShimmyParams, to: number, from?: number, steps?: number) => ShimmyScan = engine('shimmyScan');

export interface ShimmyKick {
  /** The oscillation keeps going (or grows) beyond the free play: the wheels shimmy. */
  shimmies: boolean;
  /** Steer amplitude (deg) early and late after the kick, and late ÷ early. */
  early: number;
  late: number;
  ratio: number;
}

/**
 * Time simulation with the real dead zone (free play) and a kick: the wheels knocked to `kickRate` rad/s
 * of steer (a one-sided bump), plus optional wheel imbalance (a steer torque at the wheels' spin frequency,
 * N·m amplitude). RK4, 1 ms, `seconds` long.
 */
export const shimmyKick: (p: ShimmyParams, u: number, o?: { kickRate?: number; imbalance?: number; seconds?: number }) => ShimmyKick = engine('shimmyKick');
