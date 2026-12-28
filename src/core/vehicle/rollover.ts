/**
 * Rollover (round 5, item 8): how close a car is to tipping, from the car itself.
 *
 *  - Static stability factor (SSF): half track ÷ total CG height — the lateral g a rigid car tips at.
 *  - Lift-off g: the lateral g at which the inside wheels unload, the whole car solved (body roll, tire squash,
 *    the CG moving out): lower than the SSF. Round 16, R4: "unloaded" = an inside tire carries no more than its own
 *    wheel (unsprung weight) and 1 % of the car's weight: past that its spring is spent and the wheel hangs from the
 *    body — before, 1 % of the car's weight alone, which a wheel at full droop never gets under (the solve gives up
 *    first: no lift-off found on the default car).
 *  - Tipping angle: the roll (of the whole car, about the outside contact patches) at which the total CG is over
 *    the line through them: atan(half track ÷ CG height).
 *  - Trip speed: the least sideways speed that tips the car over when its tires are stopped at once (a curb, soft
 *    ground). The impact keeps the angular momentum about the outside contact line, m·v·h = I_c·ω; it tips when
 *    ½·I_c·ω² lifts the CG over the line: m·g·(√(h² + (t/2)²) − h). So v = √(2·m·g·Δh·I_c) ÷ (m·h), with
 *    I_c = I_roll + m·(h² + (t/2)²) the roll inertia about that line.
 */
import { engine } from '../../sim/engine';
import type { VehicleInput } from './vehicle';

export interface RolloverStats {
  /** Half track ÷ CG height (g). */
  ssf: number;
  /** Lateral g at which the inside wheels unload (null: not below 3 g, or the solve failed). */
  liftOffG: number | null;
  /** Roll angle at which the CG is over the outside contact patches, deg. */
  tippingAngle: number;
  /** Least sideways speed that trips it over, m/s. */
  tripSpeed: number;
  /** What it was worked from: total mass (kg), CG height (mm), half track (mm), roll inertia about the CG (kg·m²). */
  basis: { mass: number; cgHeight: number; halfTrack: number; rollInertia: number };
}

/**
 * `input`: the car at rest (vehicleInputOf with no accelerations); `rollInertia`: the sprung body's about its CG
 * (kg·m²) — the unsprung masses are added at their wheel centers.
 */
export const rolloverStats: (input: VehicleInput, rollInertia: number) => RolloverStats | null = engine('rolloverStats');
