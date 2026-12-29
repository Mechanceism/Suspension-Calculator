/**
 * Brake fade (docs/MATH.md § Brakes, fade): one lumped rotor per wheel, heated by the braking power and
 * cooled by the air, and pad friction that falls when the rotor is hot.
 *
 *   C dT/dt = P − hA(v) (T − T_air)          C = rotor mass · 460 J/(kg·K) (cast iron)
 *   P       = braking force at the wheel · v  (all the braking energy goes into the rotor)
 *   hA(v)   = cooling · (0.2 + 0.8 · v / 27.8 m/s)   (cooling given at 100 km/h; a fifth of it at a stop)
 *
 * For constant P and v over a step the solution is exact:
 *   T(t) = T∞ + (T0 − T∞) e^(−hA t / C),  T∞ = T_air + P / hA.
 *
 * Pad friction: μ = μ0 below the fade start, falling linearly to μ0 · (1 − loss) at the fade end, then
 * staying there. The hydraulics' braking capacity scales with it, per axle.
 */

import { engine } from '../../sim/engine';
export interface BrakeThermal {
  /** Rotor mass per wheel, kg. */
  rotorMass: { front: number; rear: number };
  /** Cooling per rotor at 100 km/h (heat carried away per kelvin above the air), W/K. */
  cooling: number;
  /** Pad friction starts to fall at this rotor temperature, and has lost `fadeLoss` at `fadeEnd`, °C. */
  fadeStart: number;
  fadeEnd: number;
  /** Share of the pad friction lost at the fade end (0–1). */
  fadeLoss: number;
  /** Air temperature and the rotors' temperature at the start of a test, °C. */
  air: number;
  start: number;
  /** Drum axles: the brake factor falls faster than the lining μ (BF ∝ μ^k, k > 1); 1 (disc) when absent. */
  sensitivity?: { front: number; rear: number };
}

export interface AxleTemps { front: number; rear: number }

/** Specific heat of a cast-iron rotor, J/(kg·K). */
export const ROTOR_SPECIFIC_HEAT = 460;

/** Cooling at speed v (m/s), W/K per rotor. */
export const coolingAt: (th: BrakeThermal, v: number) => number = engine('coolingAt');

/** Pad friction as a share of its cold value at rotor temperature T (°C). */
export const padFactor: (th: BrakeThermal, T: number) => number = engine('padFactor');

/** One rotor's temperature after dt s at a braking power P (W per rotor) and speed v (m/s), exact for constant P, v. */
export const rotorStep: (th: BrakeThermal, mass: number, T0: number, P: number, v: number, dt: number) => number = engine('rotorStep');

/** Each axle's braking capacity as a share of its cold value (a drum's falls faster: its sensitivity). */
export const padFactors: (th: BrakeThermal, T: AxleTemps) => AxleTemps = engine('padFactors');
