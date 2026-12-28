/**
 * Round 11, M4c: driver injury from the seat's motion — the Brinkley Dynamic Response Criterion (BDRC), as NASA uses it
 * for crew seats (Somers, Gohmert & Brinkley, NASA/TM-2013-217380-REV1, 2017: Equations 2–4, Tables 7–9).
 *
 * Each body axis is a spring and damper under the occupant, driven by the seat's acceleration A at the seat's critical
 * point (in the seat's own axes, rotating with it): δ̈ + 2ζωn δ̇ + ωn² δ = A(t), δ the body's compression (+ toward the
 * seat). Its dynamic response DR = ωn² δ / g; ωn and ζ change with the sign of δ (Table 8). The injury risk criterion
 * β(t) = √(Σ (DR / DRlim)²) over the three axes, against the limits of a risk level (Table 9); its most over the run is
 * the IRC, ≤ 1 at that level's risk (Table 7: low ≈ 0.5 %, medium ≈ 5 %, high ≈ 50 %). The vertical axis (eyeballs down)
 * is the Dynamic Response Index, the best backed by data: its risks come from USAF ejection seats' spinal injuries
 * (medium limit 18.0). The model is for an upright, belted occupant.
 *
 * A here is the acceleration the seat feels (what an accelerometer on it reads: its acceleration less gravity), so at
 * rest the spine carries 1 g (DR 1) and in free flight nothing; axes: x forward, y to the left, z up.
 */

import { call, engine } from '../../sim/engine';

export type Axis = 'x' | 'y' | 'z';
export type RiskLevel = 'low' | 'medium';

/** The model's state: each axis's compression (m) and its rate (m/s); null until the first step (it starts settled). */
export interface SpineState { d: [number, number, number]; dd: [number, number, number]; started: boolean }
export const newSpine: () => SpineState = engine('newSpine');

/**
 * One step of h seconds with the seat's felt acceleration A (m/s², x forward, y left, z up) held through it (the change of
 * the seat's velocity over the step ÷ h: a hard stop's impulse is kept whole). The first step starts settled under A.
 */
export function spineStep(s: SpineState, A: [number, number, number], h: number): void {
  Object.assign(s, call<SpineState>('spineStep', [s, A, h]));
}

/** Each axis's dynamic response now (ωn² δ / g, with ωn by δ's sign). */
export const dynamicResponse: (s: SpineState) => [number, number, number] = engine('dynamicResponse');

/** β against a level's limits, and the axis that gives the most of it (its DR and its limit, signed). */
export const riskCriterion: (dr: [number, number, number], level: RiskLevel) => { beta: number; axis: Axis; dr: number; limit: number } = engine('riskCriterion');

/** What an axis's response means for the driver, by its sign (y: + = the seat pushed to the left, the driver thrown right). */
export function injuryDirection(axis: Axis, dr: number): string {
  if (axis === 'z') return dr >= 0 ? 'down into the seat (the spine compressed)' : 'up out of the seat (against the belts)';
  if (axis === 'x') return dr >= 0 ? 'back into the seat' : 'forward into the belts';
  return dr >= 0 ? 'sideways, to the right' : 'sideways, to the left';
}
